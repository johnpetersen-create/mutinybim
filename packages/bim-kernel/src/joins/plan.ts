import { framedLayoutOf } from "../hosting/framed-layout";
import { outsideWallCut, PLAN_CUT_HEIGHT_MM, planGapsOf, wallOverGaps } from "../hosting/voids";
import { classFramingOf } from "../kinds/class-solids-point";
import { resolveElementMaterial } from "../materials";
import { activeClassRegistry } from "../registry";
import type { KindPlanGraphicsFace, PlanGraphic } from "../registry/kind-row-faces";
import type { Vec2 } from "../types";
import { recessesAt } from "../hosting/wall-cuts";
import { layerJointPoint, layerJointsOf } from "./layer-joints";
import { cutWallPlan } from "./recess-plan";
import { lineJoinsOf, lineMeetingsOf, type LineJoins } from "./solve";

interface Span {
  readonly a: number;
  readonly b: number;
}

const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });

function pointOn(j: LineJoins, d: number, side: 1 | -1): Vec2 {
  const half = j.widthMm / 2;
  return { x: j.start.x + j.u.x * d + j.n.x * side * half, y: j.start.y + j.u.y * d + j.n.y * side * half };
}

function mergeSpans(spans: readonly Span[]): Span[] {
  if (spans.length <= 1) return [...spans];
  const sorted = [...spans].sort((x, y) => x.a - y.a);
  const out: Span[] = [];
  for (const s of sorted) {
    const prev = out[out.length - 1];
    if (prev && s.a <= prev.b + 0.5) {
      out[out.length - 1] = { a: prev.a, b: Math.max(prev.b, s.b) };
    } else {
      out.push(s);
    }
  }
  return out;
}

function greyToHex(grey: number): string {
  const v = Math.round(Math.max(0, Math.min(1, grey)) * 255);
  const h = v.toString(16).padStart(2, "0");
  return `#${h}${h}${h}`;
}

/**
 * Plan graphics for a line-placed host with joins (`planGraphics` face):
 * building cut poché fill (split around hosted openings), both faces as
 * cut lines trimmed or mitered at corners and broken cleanly at both hosted
 * voids and tee/cross meetings, jamb caps at openings, and end caps where free.
 * Fine detail at a large scale adds the joints between its material layers
 * (`layerJointsOf`), broken at hosted voids.
 * A ceiling plan adds the wall it sees over each opening, as thin lines along
 * both faces between the jambs.
 */
export const lineJoinPlanGraphics: KindPlanGraphicsFace = (el, ctx) => {
  const standing = ctx.standing ?? null;
  const j = lineJoinsOf(ctx.elements, el.id, undefined, standing);
  if (!j) return null;
  const cutMm = ctx.cutHeightMmOf?.(el) ?? PLAN_CUT_HEIGHT_MM;
  const gaps = planGapsOf(ctx.elements, el.id, cutMm, standing);
  const at = (d: number, side: 1 | -1): Vec2 => pointOn(j, d, side);
  const out: PlanGraphic[] = [];
  const recesses = el.kind === "wall" ? recessesAt(ctx.elements, el, cutMm) : [];
  // At a sloping join a jamb can end inside the wall. Clip the fill and jamb together, as for a recess.
  const { startLeft, startRight, endLeft, endRight } = j.faces;
  const cutsJoin = gaps.some(({ a, b }) =>
    (startLeft !== startRight && a < Math.max(startLeft, startRight)) ||
    (endLeft !== endRight && b > Math.min(endLeft, endRight)));
  const cutPlan = el.kind === "wall" && (recesses.length > 0 || cutsJoin) ? cutWallPlan(el, j, gaps, recesses) : null;
  // Looking up, the wall over each opening's head. One that reaches the wall's top has none, so its gap stays blank.
  const overGaps = ctx.lookingUp && el.kind === "wall" ? mergeSpans(wallOverGaps(ctx.elements, el, cutMm, gaps, standing)) : [];

  // 1. Cut poché fill polygon(s), split cleanly around hosted door/window openings.
  const mat = resolveElementMaterial({ elements: ctx.elements }, el);
  const isCurtain = mat?.pattern === "glass" || mat?.category === "glazing";
  if (isCurtain) {
    // Storefront / glazed assembly in plan (AIA / ISO 128): backing mask, thin frame rails, double glazing pane and
    // hollow mullions from the layout the 3D view draws, broken at hosted openings.
    // Returns early so opaque solid-wall cut lines never draw over the glazing or create blobs at wall joins.
    const layout = framedLayoutOf(ctx.elements, el, "height" in el && typeof el.height === "number" ? el.height : 0, standing, classFramingOf(el, ctx.elements, activeClassRegistry()));
    if (layout) {
      const frameHalf = Math.min(j.widthMm * 0.42, 48);
      const glassHalf = Math.min(j.widthMm * 0.14, 14);
      const panePt = (d: number, off: number): Vec2 => ({
        x: j.start.x + j.u.x * d + j.n.x * off,
        y: j.start.y + j.u.y * d + j.n.y * off,
      });
      const box = (s: Span, pen: "none" | "thin"): PlanGraphic => ({
        form: "polyline",
        points: [panePt(s.a, frameHalf), panePt(s.b, frameHalf), panePt(s.b, -frameHalf), panePt(s.a, -frameHalf)],
        closed: true,
        pen,
        fill: "#ffffff",
      });
      let from = layout.start;
      const runs: Span[] = [];
      for (const g of mergeSpans(gaps)) {
        if (g.a > from) runs.push({ a: from, b: Math.min(g.a, layout.end) });
        from = Math.max(from, g.b);
      }
      if (layout.end > from) runs.push({ a: from, b: layout.end });
      for (const run of runs) {
        out.push(box(run, "none"));
        for (const off of [frameHalf, -frameHalf, glassHalf, -glassHalf]) out.push({ form: "line", a: panePt(run.a, off), b: panePt(run.b, off), pen: "thin" });
      }
      for (const u of layout.uprights) if (runs.some((r) => u.a >= r.a - 0.5 && u.b <= r.b + 0.5)) out.push(box(u, "thin"));
      for (const h of overGaps) for (const off of [frameHalf, -frameHalf]) out.push({ form: "line", a: panePt(h.a, off), b: panePt(h.b, off), pen: "thin" });
    }
    return out;
  }
  if (mat?.planCutHatch !== "none") {
    const pocheFill =
      typeof mat?.planCutFill === "string"
        ? mat.planCutFill
        : typeof mat?.planCutFill === "number"
          ? greyToHex(mat.planCutFill)
          : j.widthMm >= 180
            ? "#b8b5ae"
            : "#d6d3cc";
    for (const points of cutPlan?.fills ?? []) out.push({ form: "polyline", points, closed: true, pen: "none", fill: pocheFill });
    let curL = j.faces.startLeft;
    let curR = j.faces.startRight;
    for (const g of cutPlan ? [] : gaps) {
      if (g.b <= Math.min(curL, curR) || g.a >= Math.max(j.faces.endLeft, j.faces.endRight)) continue;
      const stopL = Math.min(g.a, j.faces.endLeft);
      const stopR = Math.min(g.a, j.faces.endRight);
      if (stopL > curL + 0.5 || stopR > curR + 0.5) {
        out.push({
          form: "polyline",
          points: [at(curL, 1), at(stopL, 1), at(stopR, -1), at(curR, -1)],
          closed: true,
          pen: "none",
          fill: pocheFill,
        });
      }
      curL = Math.max(curL, g.b);
      curR = Math.max(curR, g.b);
    }
    if (!cutPlan && (j.faces.endLeft > curL + 0.5 || j.faces.endRight > curR + 0.5)) {
      out.push({
        form: "polyline",
        points: [at(curL, 1), at(j.faces.endLeft, 1), at(j.faces.endRight, -1), at(curR, -1)],
        closed: true,
        pen: "none",
        fill: pocheFill,
      });
    }
  }

  // 2. Collect face breaks from hosted voids, teeing walls (`meetings.onFace`), and perpendicular solid walls meeting at endpoints (`meetings.atEnds`).
  const isGlazedId = (otherId: string): boolean => {
    const oEl = ctx.elements[otherId];
    if (!oEl) return false;
    const oMat = resolveElementMaterial({ elements: ctx.elements }, oEl);
    return oMat?.pattern === "glass" || oMat?.category === "glazing";
  };
  const leftBreaks: Span[] = [...gaps, ...recesses.filter((r) => r.side === 1)];
  const rightBreaks: Span[] = [...gaps, ...recesses.filter((r) => r.side === -1)];
  const meetings = lineMeetingsOf(ctx.elements, el.id, undefined, standing);
  const addBreakFrom = (otherId: string, otherEnd: "start" | "end" | null): void => {
    if (isGlazedId(otherId)) return;
    const other = lineJoinsOf(ctx.elements, otherId, undefined, standing);
    if (!other) return;
    // Skip collinear continuations (they meet end-to-end, not on left/right faces)
    if (Math.abs(j.u.x * other.u.y - j.u.y * other.u.x) < 0.05) return;
    const away: Vec2 = otherEnd === "start" ? other.u : otherEnd === "end" ? { x: -other.u.x, y: -other.u.y } : { x: 0, y: 0 };
    if (away.x === 0 && away.y === 0) return;
    const side: 1 | -1 = dot(j.n, away) >= 0 ? 1 : -1;
    const dL = otherEnd === "start" ? other.faces.startLeft : other.faces.endLeft;
    const dR = otherEnd === "start" ? other.faces.startRight : other.faces.endRight;
    const pL = pointOn(other, dL, 1);
    const pR = pointOn(other, dR, -1);
    const t1 = dot(sub(pL, j.start), j.u);
    const t2 = dot(sub(pR, j.start), j.u);
    const span: Span = { a: Math.min(t1, t2), b: Math.max(t1, t2) };
    if (span.b - span.a > 1) {
      if (side === 1) leftBreaks.push(span);
      else rightBreaks.push(span);
    }
  };
  if (meetings) {
    for (const f of meetings.onFace) addBreakFrom(f.otherId, f.otherEnd);
    for (const e of meetings.atEnds) addBreakFrom(e.otherId, e.otherEnd);
  }

  const along = (point: (d: number) => Vec2, from: number, to: number, breaks: readonly Span[], pen: "cut" | "thin"): void => {
    let s = from;
    for (const g of breaks) {
      if (g.b <= s || g.a >= to) continue;
      if (g.a > s) out.push({ form: "line", a: point(s), b: point(g.a), pen });
      s = Math.max(s, g.b);
    }
    if (to > s) out.push({ form: "line", a: point(s), b: point(to), pen });
  };
  const face = (side: 1 | -1, from: number, to: number, breaks: readonly Span[]): void => along((d) => at(d, side), from, to, mergeSpans(breaks), "cut");
  face(1, j.faces.startLeft, j.faces.endLeft, leftBreaks);
  face(-1, j.faces.startRight, j.faces.endRight, rightBreaks);

  // 2b. Joints between material layers. A teeing wall stops on the face, so its layers never break this wall's.
  const joints = layerJointsOf(ctx.elements, el, ctx, j);
  if (joints.length > 0) {
    const breaks = mergeSpans(el.kind === "wall" ? [...gaps, ...outsideWallCut(el, cutMm)] : gaps);
    for (const joint of joints) {
      // A recess that reaches a joint takes it out.
      const gone = recesses.filter((r) => r.side * joint.offsetMm > j.widthMm / 2 - r.depthMm - 0.5);
      along((d) => layerJointPoint(j, d, joint.offsetMm), joint.from, joint.to, gone.length > 0 ? mergeSpans([...breaks, ...gone]) : breaks, "thin");
    }
  }

  // 3. Opening jamb cap lines.
  for (const [a, b] of cutPlan?.lines ?? []) out.push({ form: "line", a, b, pen: "cut" });
  for (const g of cutPlan ? [] : gaps) {
    out.push({ form: "line", a: at(g.a, 1), b: at(g.a, -1), pen: "cut" });
    out.push({ form: "line", a: at(g.b, 1), b: at(g.b, -1), pen: "cut" });
  }

  // 3b. The wall seen over each opening.
  for (const h of overGaps) for (const side of [1, -1] as const) {
    const a = Math.max(h.a, side === 1 ? startLeft : startRight);
    const b = Math.min(h.b, side === 1 ? endLeft : endRight);
    if (b > a) out.push({ form: "line", a: at(a, side), b: at(b, side), pen: "thin" });
  }

  // 4. End caps: at free ends, outer-extending butt/cross caps, or where a solid wall meets only glazed walls (so solid walls close cleanly against storefront mullions).
  const [start, end] = j.cleanups;
  const onlyGlazedAt = (c: typeof start): boolean => c.with.length > 0 && c.with.every((id) => isGlazedId(id));
  if (
    start.style === "free" ||
    onlyGlazedAt(start) ||
    ((start.style === "butt" || start.style === "cross") && j.faces.startLeft < -1 && j.faces.startRight < -1)
  ) {
    for (const [a, b] of cutPlan ? cutPlan.startCap : [[at(j.faces.startLeft, 1), at(j.faces.startRight, -1)] as const]) out.push({ form: "line", a, b, pen: "cut" });
  }
  if (
    end.style === "free" ||
    onlyGlazedAt(end) ||
    ((end.style === "butt" || end.style === "cross") && j.faces.endLeft > j.length + 1 && j.faces.endRight > j.length + 1)
  ) {
    for (const [a, b] of cutPlan ? cutPlan.endCap : [[at(j.faces.endLeft, 1), at(j.faces.endRight, -1)] as const]) out.push({ form: "line", a, b, pen: "cut" });
  }
  return out;
};
