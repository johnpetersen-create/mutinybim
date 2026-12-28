// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, quantityText, type ClassPlanGraphicsRow, type PlanGraphic, type Vec2 } from "@permitzip/bim-kernel";
import { addForces, forceSum, NO_FORCE, TRANSFER_CASES, type CaseForces } from "./transfer-engine";
import { gravityTransferOf } from "./transfer-from-model";
import { GRAVITY_TRANSFER_CLASS } from "./transfer-settings";

/**
 * What a gravity transfer set draws on a plan. The kernel shows a record only on
 * the plan of its own level, so that plan draws the whole path: its own storey
 * in ink, the walls and posts of the storeys above in halftone. A load that
 * reaches nothing, and a post or header the path needs, print in ink on any
 * storey: a problem is never greyed out.
 *
 * - each bearing wall the path loads on that storey: a wide dashed line along
 *   it, and the line load it carries down, by case (D, L, Lr, S);
 * - each post: its outline and its load by case;
 * - each stud pack that takes a concentrated load: a mark and that load;
 * - each foundation reached: its reaction by case;
 * - each load that reaches nothing: a cross and "NO SUPPORT";
 * - each post or header the path needs: a dashed circle and what is needed.
 *
 * Labels stack at fixed paper offsets from their point, so marks that share a
 * point (a girder post, a ridge post above it, a footing and a wall all at a
 * gable's middle) read apart: reaction 13 mm above, a post above 8 mm above, a
 * wall 3 mm above, a post 4 mm below, a needed post or header 10 mm below.
 *
 * Every number is the engine's, in the model's units; no combination is
 * printed. Nothing at coarse detail.
 */

/** Label text height on paper, mm. */
const LABEL_MM = 1.6;

const CASE_MARK: Readonly<Record<(typeof TRANSFER_CASES)[number], string>> = { dead: "D", floor_live: "L", roof_live: "Lr", snow: "S", wind_down: "W", wind_up: "W up" };

export const GRAVITY_TRANSFER_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: GRAVITY_TRANSFER_CLASS,
  label: "Gravity load path",
  planGraphics(el, ctx) {
    if (ctx.detail === "coarse") return [];
    const units = ctx.unitSystem ?? "imperial";
    const read = gravityTransferOf(ctx.elements, el, units);
    if (!read) return [];
    // This storey: from just below this level to just below the next one up.
    const levels = elementsOfKind(ctx.elements, "level").flatMap((l) => (l.kind === "level" ? [l.elevationMm] : [])).sort((a, b) => a - b);
    const here = ctx.elements[ctx.levelId];
    const z0 = here?.kind === "level" ? here.elevationMm - 300 : -Infinity;
    const next = levels.find((z) => z > z0 + 300 + 1);
    const z1 = next === undefined ? Infinity : next - 300;
    const onStorey = (z: number) => z >= z0 && z < z1;
    const own = "placement" in el && el.placement?.kind === "point" ? el.placement.levelId === ctx.levelId : false;
    const above = (z: number) => own && z >= z1;
    const anyShown = (z: number) => onStorey(z) || above(z);
    const text = (scale: number) => Math.max(60, scale * 2.2);
    const h = text(ctx.scale);
    const byCase = (f: CaseForces, per?: number) =>
      TRANSFER_CASES.filter((c) => Math.abs(f[c]) > 1e-6).map((c) => `${CASE_MARK[c]} ${per ? quantityText(units, "line_load", (f[c] / per) * 1000) : quantityText(units, "force", f[c])}`).join("  ");
    const out: PlanGraphic[] = [];
    // Text sizes are on paper; marks are in the model, scaled to read the same at any scale.
    const label = (at: Vec2, s: string, bold = false, dy = 0) => { if (s) out.push({ form: "text", at, text: s, heightMm: LABEL_MM, rotationDeg: 0, anchor: "middle", bold, ...(dy ? { paperOffsetMm: { x: 0, y: dy } } : {}) }); };

    const walls = new Map<string, { a: Vec2; b: Vec2 }>();
    for (const e of read.edges) if (e.toKind === "wall") walls.set(e.to, { a: e.at, b: e.at });
    for (const w of read.result.walls) {
      const el2 = ctx.elements[w.id];
      if (el2?.kind !== "wall" || forceSum(w.received) <= 0) continue;
      // Its storey is where it stands: the edge it hands its load down by starts at its base (what it carries arrives at its top).
      const edge = read.edges.find((e) => e.from === w.id) ?? read.edges.find((e) => e.to === w.id);
      if (!edge || !anyShown(edge.z)) continue;
      if (!onStorey(edge.z)) {
        out.push({ form: "line", a: el2.start, b: el2.end, pen: "medium", dash: "dashed", tone: "halftone" });
        continue;
      }
      const length = Math.hypot(el2.end.x - el2.start.x, el2.end.y - el2.start.y);
      out.push({ form: "line", a: el2.start, b: el2.end, pen: "wide", dash: "dashed" });
      const mid = { x: (el2.start.x + el2.end.x) / 2, y: (el2.start.y + el2.end.y) / 2 };
      label(mid, `${w.label}: ${byCase(w.received, length)}`, false, -3);
    }
    for (const p of read.result.posts) {
      const edge = read.edges.find((e) => e.from === p.id);
      if (!edge || !anyShown(edge.z) || forceSum(p.load) <= 0) continue;
      if (!onStorey(edge.z)) {
        const k = 70;
        out.push({ form: "polyline", points: [{ x: edge.at.x - k, y: edge.at.y - k }, { x: edge.at.x + k, y: edge.at.y - k }, { x: edge.at.x + k, y: edge.at.y + k }, { x: edge.at.x - k, y: edge.at.y + k }], closed: true, pen: "medium", tone: "halftone" });
        label(edge.at, `${p.label} above: ${byCase(p.load)}`, false, -8);
        continue;
      }
      out.push({ form: "rect", center: edge.at, size: { x: 89, y: 89 }, pen: "cut" });
      label(edge.at, `${p.label}: ${byCase(p.load)}`, false, 4);
    }
    for (const w of read.result.walls) for (const k of w.packs) {
      const edge = read.edges.find((e) => e.to === w.id && k.from.includes(e.from));
      if (!edge || !anyShown(edge.z - 300)) continue;
      out.push({ form: "rect", center: edge.at, size: { x: 120, y: 120 }, pen: "cut" });
      label(edge.at, `${k.label}: ${byCase(k.load)}`, false, 8);
    }
    const reactions = new Map<string, { at: Vec2; n: number; load: CaseForces }>();
    for (const e of read.edges) {
      if (e.toKind !== "foundation" || !onStorey(e.z + 300)) continue;
      const r = reactions.get(e.to) ?? { at: { x: 0, y: 0 }, n: 0, load: NO_FORCE };
      r.at = { x: r.at.x + e.at.x, y: r.at.y + e.at.y };
      r.n += 1;
      r.load = addForces(r.load, e.load);
      reactions.set(e.to, r);
    }
    for (const [id, r] of reactions) {
      const at = { x: r.at.x / r.n, y: r.at.y / r.n };
      out.push({ form: "arc", center: at, radiusMm: h, startDeg: 0, sweepDeg: 360, pen: "medium" });
      label(at, `R ${id}: ${byCase(r.load)}`, true, -13);
    }
    for (const m of read.result.missing) {
      if (!anyShown(m.z)) continue;
      const k = h * 0.8;
      out.push({ form: "line", a: { x: m.at.x - k, y: m.at.y - k }, b: { x: m.at.x + k, y: m.at.y + k }, pen: "wide" });
      out.push({ form: "line", a: { x: m.at.x - k, y: m.at.y + k }, b: { x: m.at.x + k, y: m.at.y - k }, pen: "wide" });
    }
    const seenMissing = new Set<string>();
    for (const m of read.result.missing) {
      if (!anyShown(m.z) || seenMissing.has(m.from)) continue;
      seenMissing.add(m.from);
      label(m.at, `NO SUPPORT: ${m.from}`, true, -4);
    }
    for (const p of read.result.proposals) {
      if (p.kind === "support" || p.kind === "blocking" || !anyShown(p.z)) continue;
      out.push({ form: "arc", center: p.at, radiusMm: h * 1.4, startDeg: 0, sweepDeg: 360, pen: "thin", dash: "hidden" });
      label(p.at, p.kind === "post" ? "POST NEEDED?" : "HEADER FOR POINT LOAD?", false, 10);
    }
    return out;
  },
};
