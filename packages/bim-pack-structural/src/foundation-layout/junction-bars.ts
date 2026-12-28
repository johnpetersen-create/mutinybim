// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { bar, barSizeSchema } from "../aci-concrete";
import { barWeight, bendRadius, hookDrop, hookLength, lapLength, straightLength } from "./bar-anchorage";
import { n2, Tally, type FoundationCheckItem } from "./check-tally";
import type { FoundationDesignRead } from "./foundation-checks";
import type { FoundationPlan, PlannedJoint, PlannedStrip } from "./foundation-plan";

/**
 * Bars where footings meet, step or end in a pad: whether the bars stated
 * there carry on the strips' own, from the concrete that is really there. Laps
 * count from the face of the footing the bars turn into or cross, and are
 * Class B: every bar is lapped at one place. Bars stated for a kind of
 * junction go at every one of that kind.
 */

const num = z.number().finite();
const bent = z.strictObject({ size: barSizeSchema, count: z.number().int().min(1).max(200), /** Each leg, from the outside of its bend. */ legIn: num.positive() });
export const junctionsSchema = z.strictObject({
  /** L bars round a corner. */ corner: bent.optional(),
  /** L bars from the strip that ends into the one that runs past. */ tee: bent.optional(),
  /** Hooked bars from each strip across the step's leg, lapped with the strip's own. */ step: z.strictObject({ size: barSizeSchema, count: z.number().int().min(1).max(200), lapIn: num.positive() }).optional(),
  /** Where one strip carries on into the next at one height. */ inLine: z.strictObject({ lapIn: num.positive() }).optional(),
  /** Both strips' bars run through where they cross. */ cross: z.literal("continuous").optional(),
  /** How far a strip's bars run into a pad. */ pad: z.strictObject({ embedIn: num.positive() }).optional(),
  /** L bars that turn the stem walls' level bars at a corner or tee. */ wall: z.strictObject({ size: barSizeSchema, spacingIn: num.positive().max(48), legIn: num.positive() }).optional(),
});

export interface JunctionCheck {
  readonly kind: PlannedJoint["kind"]; readonly between: readonly [string, string];
  /** "none": no bars run here, so none have to carry on. A step or corner whose bars aren't stated reads not checked. */
  readonly status: "ok" | "over" | "not_checked" | "none";
  readonly why: string;
  readonly items: readonly FoundationCheckItem[];
  /** Bars this junction adds. */
  readonly bars: readonly { readonly size: string; readonly count: number; readonly lengthFt: number; readonly weightLb: number }[];
}

const COVER = 3;
const LAP = "ACI 318-19 25.5.2", HOOK = "ACI 318-19 25.4.3.1", STRAIGHT = "ACI 318-19 25.4.2.4", KEEP = "ACI 318-19 13.2.8.2";

export function checkJunctions(plan: FoundationPlan, d: FoundationDesignRead | null): JunctionCheck[] {
  const strips = new Map(plan.strips.map((s) => [s.hostId, s])), stems = new Map(plan.stems.map((s) => [s.hostId, s]));
  const headingOf = (s: PlannedStrip, toward: PlannedStrip): readonly [number, number] => {
    if (!s.arc) { const l = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y); return [(s.end.x - s.start.x) / l, (s.end.y - s.start.y) / l]; }
    // A curve heads square to its radius, at the end nearer the other strip.
    const mid = { x: (toward.start.x + toward.end.x) / 2, y: (toward.start.y + toward.end.y) / 2 }, near = Math.hypot(s.start.x - mid.x, s.start.y - mid.y) < Math.hypot(s.end.x - mid.x, s.end.y - mid.y) ? s.start : s.end;
    return [-(near.y - s.arc.center.y) / s.arc.radiusMm, (near.x - s.arc.center.x) / s.arc.radiusMm];
  };
  return plan.joints.map((j): JunctionCheck => {
    const [a, b] = j.between, out = (status: JunctionCheck["status"], why: string, items: readonly FoundationCheckItem[] = [], bars: JunctionCheck["bars"] = []): JunctionCheck => ({ kind: j.kind, between: j.between, status, why, items, bars });
    if (j.kind === "over") return out("none", "One passes over the other without touching it");
    const [p, q] = [strips.get(a), strips.get(b)], stepped = Math.abs(j.stepMm) > 1, stated = d?.junctions, run = d?.strip?.longitudinal, size = barSizeSchema.safeParse(run?.size);
    if (!d) return out("not_checked", "State the strips' bars and the bars at their junctions");
    const t = new Tally(), bars: { size: string; count: number; lengthFt: number; weightLb: number }[] = [];
    const add = (s: z.output<typeof barSizeSchema>, count: number, inches: number) => bars.push({ size: s, count, lengthFt: (count * inches) / 12, weightLb: (count * inches * barWeight(s)) / 12 });
    const done = (): JunctionCheck => { const items = t.list(), over = items.filter((i) => i.status === "over"), left = items.filter((i) => i.status === "not_checked"); return out(over.length ? "over" : left.length ? "not_checked" : "ok", [...over, ...left].map((i) => i.words).join(". ") || "The bars here carry on the strips' own", items, bars); };
    walls();
    if (!run || !size.success) {
      if (stepped) { t.skip("j:bars", "Bars at the step", "The footing steps here and no bars along the strips or through the step are stated"); return done(); }
      return t.items.size || t.missing.length ? done() : out("none", "No bars run along the strips, so none turn or lap here");
    }
    const main = size.data, own = bar(main), fc = d.fcPsi, fy = d.fyPsi;
    if (!fc || !fy) return out("not_checked", "State the concrete and bar strengths (fcPsi, fyPsi)");
    const spacing = (s: PlannedStrip, count: number) => Math.max(1, (s.widthMm / 25.4 - 2 * COVER) / Math.max(1, count - 1));
    const wide = (s: PlannedStrip) => s.widthMm / 25.4, long = (s: PlannedStrip) => s.lengthMm / 25.4;
    const enough = (s: { readonly size: typeof main; readonly count: number }) => t.put("j:area", "Bars against the strips' own", KEEP, (own.area * run.count) / (bar(s.size).area * s.count), "size", `${s.count} ${s.size} bars give ${n2(bar(s.size).area * s.count)} in2 where the strips have ${n2(own.area * run.count)}`);
    /** Through the other strip, along this one, corner to corner of a skewed crossing. */
    const over = (s: PlannedStrip, o: PlannedStrip) => { const [u, v] = [headingOf(s, o), headingOf(o, s)], sin = Math.max(0.5, Math.abs(u[0] * v[1] - u[1] * v[0])); return wide(o) / sin; };

    if (j.kind === "pad") {
      const pad = plan.pads.find((x) => x.hostId === b), s = p;
      if (!pad || !s) return out("not_checked", "The pad here isn't known");
      if (!stated?.pad) { t.skip("j:pad", "Bars into the pad", "State how far the strip's bars run into the pad"); return done(); }
      // The strip's line through the pad, less cover on the far side.
      const u = headingOf(s, s), cut = pad.outline.flatMap((c, i) => { const e = pad.outline[(i + 1) % pad.outline.length] ?? c, f = (c.x - s.start.x) * -u[1] + (c.y - s.start.y) * u[0], g = (e.x - s.start.x) * -u[1] + (e.y - s.start.y) * u[0]; return f >= 0 === g >= 0 ? [] : [((c.x + ((e.x - c.x) * f) / (f - g) - s.start.x) * u[0] + (c.y + ((e.y - c.y) * f) / (f - g) - s.start.y) * u[1]) / 25.4]; });
      const room = cut.length > 1 ? Math.max(...cut) - Math.min(...cut) - COVER : 0, needs = straightLength(main, fy, fc, COVER, spacing(s, run.count));
      t.put("j:pad", "Bars into the pad", STRAIGHT, needs / Math.max(1e-6, Math.min(stated.pad.embedIn, room)), "size", `The strip's ${main} bars need ${n2(needs)} in in the pad, run ${n2(stated.pad.embedIn)} in, and have room for ${n2(room)}`);
      add(main, run.count, stated.pad.embedIn);
      return done();
    }
    if (!p || !q) return out("not_checked", "The strips here aren't known");

    if (j.kind === "step" || stepped) {
      const leg = plan.legs.find((l) => l.kind === "leg" && j.between.includes(l.hostId) && j.between.includes(l.lowerId)), carry = plan.legs.find((l) => l.kind === "infill" && j.between.includes(l.hostId) && j.between.includes(l.lowerId));
      const [high, low] = j.stepMm > 0 ? [q, p] : [p, q], rise = Math.abs(j.stepMm) / 25.4, use = stated?.step;
      if (!use) { t.skip("j:step", "Bars through the step", `The footing steps ${n2(rise)} in and no bars through the step are stated`); return done(); }
      if (!leg) { t.put("j:step", "Bars through the step", KEEP, 9.99, "size", `The footing steps ${n2(rise)} in with no leg of concrete to carry its bars down. Give the higher strip a step leg`); return done(); }
      enough(use);
      const { db } = bar(use.size), gap = spacing(high, use.count), lap = lapLength(use.size, main, fy, fc, COVER, gap), reach = hookLength(use.size, fy, fc, gap);
      const across = (leg.widthMm + (carry?.widthMm ?? 0)) / 25.4 - COVER;
      t.put("j:lap", "Lap with the strips' bars", LAP, lap / Math.min(use.lapIn, long(high) - leg.widthMm / 25.4 - COVER, j.kind === "step" ? Infinity : long(low) - COVER), "size", `Step bars need to lap ${n2(lap)} in and are stated to lap ${n2(use.lapIn)}`);
      t.put("j:hook", "Hook across the step's leg", HOOK, reach / Math.max(1e-6, j.kind === "step" ? across : leg.widthMm / 25.4 - COVER), "size", `A hooked ${use.size} bar needs ${n2(reach)} in and the leg gives ${n2(j.kind === "step" ? across : leg.widthMm / 25.4 - COVER)}`);
      // The higher bars hook down to the lower strip's; the lower ones hook up through the leg into the higher strip.
      t.put("j:drop", "Room for the hooks", "ACI 318-19 25.3.1", hookDrop(use.size) / Math.max(1e-6, rise + Math.min(high.thicknessMm, low.thicknessMm) / 25.4 - 2 * COVER), "size", `A ${use.size} hook drops ${n2(hookDrop(use.size))} in and the step has ${n2(rise + Math.min(high.thicknessMm, low.thicknessMm) / 25.4 - 2 * COVER)}`);
      t.put("j:thick", "Concrete through the step", "ACI 318-19 13.3.1.3", Math.min(high.thicknessMm, low.thicknessMm) / leg.widthMm, "size", `The leg is ${n2(leg.widthMm / 25.4)} in thick where the strips are ${n2(Math.min(high.thicknessMm, low.thicknessMm) / 25.4)}`);
      add(use.size, (j.kind === "step" ? 1 : 2) * use.count, use.lapIn + leg.widthMm / 25.4 - COVER + hookDrop(use.size) - bendRadius(use.size) - db);
      return done();
    }
    if (j.kind === "in_line") {
      if (!stated?.inLine) { t.skip("j:lap", "Lap where one strip carries on", "State how far the strips' bars lap where one carries on into the next"); return done(); }
      const lap = lapLength(main, main, fy, fc, COVER, Math.min(spacing(p, run.count), spacing(q, run.count)));
      t.put("j:lap", "Lap where one strip carries on", LAP, lap / Math.min(stated.inLine.lapIn, long(p) - COVER, long(q) - COVER), "size", `The strips' ${main} bars need to lap ${n2(lap)} in and are stated to lap ${n2(stated.inLine.lapIn)}`);
      add(main, run.count, stated.inLine.lapIn);
      return done();
    }
    if (j.through && plan.pads.some((x) => x.hostId === j.through)) return t.items.size || t.missing.length ? done() : out("none", "Both strips end in a pad here: see where each meets it");
    if (j.kind === "cross") {
      if (!stated?.cross) { t.skip("j:cross", "Bars through a crossing", 'State that both strips\' bars run through where they cross (cross: "continuous")'); return done(); }
      // One mat sits on the other: the upper strip's bars stand a bar higher.
      t.put("j:cross", "Bars through a crossing", KEEP, 0, "size", "Both strips' bars run through, one set on top of the other");
      return done();
    }
    // A corner turns both strips' bars; a tee turns the ending strip's into the one that runs past.
    const use = j.kind === "corner" ? stated?.corner : stated?.tee, what = j.kind === "corner" ? "corner" : "tee";
    if (!use) { t.skip(`j:${what}`, `Bars at the ${what}`, `No bars are stated to carry the strips' own round this ${what}`); return done(); }
    enough(use);
    const ending = j.through === p.hostId ? [[q, p]] as const : [[p, q]] as const, legs = j.kind === "corner" ? [[p, q], [q, p]] as const : ending, gap = Math.min(spacing(p, use.count), spacing(q, use.count));
    for (const [s, o] of legs) {
      const lap = lapLength(use.size, main, fy, fc, COVER, gap), there = Math.min(use.legIn, long(s) - COVER) - (over(s, o) - COVER);
      t.put("j:lap", "Lap past the other strip", LAP, there > 0 ? lap / there : 9.99, "size", `${use.size} bars lap ${n2(Math.max(0, there))} in past the other strip's face and need ${n2(lap)}`);
    }
    if (j.kind === "tee") for (const [s, o] of ending) {
      const needs = hookLength(use.size, fy, fc, gap), room = over(s, o) - COVER - own.db;
      t.put("j:hook", "Hook into the strip that runs past", HOOK, needs / Math.max(1e-6, room), "size", `A hooked ${use.size} bar needs ${n2(needs)} in and the strip that runs past gives ${n2(room)}`);
    }
    const tail = bendRadius(use.size) + 13 * bar(use.size).db;
    t.put("j:bend", "Straight past the bend", "ACI 318-19 25.3.1", tail / use.legIn, "size", `Each leg is ${n2(use.legIn)} in and a bend with its tail takes ${n2(tail)}`);
    add(use.size, use.count, 2 * use.legIn);
    return done();

    /** Level bars of two stem walls that meet. */
    function walls() {
      const [v, w] = [stems.get(a), stems.get(b)], [x, y] = [d?.stems?.[a]?.bars, d?.stems?.[b]?.bars];
      if (!v || !w || !x || !y || (j.kind !== "corner" && j.kind !== "tee")) return;
      const use_ = stated?.wall;
      if (!use_ || !d?.fcPsi || !d.fyPsi) { t.skip("j:wall", "Stem walls' level bars at the junction", "No bars are stated to carry the stem walls' level bars round this junction"); return; }
      for (const [mine, other] of [[x, w], [y, v]] as const) {
        const lap = lapLength(use_.size, mine.horizontal.size, d.fyPsi, d.fcPsi, mine.coverIn, Math.max(use_.spacingIn, mine.horizontal.spacingIn)), there = use_.legIn - (other.thicknessMm / 25.4 - 1.5);
        t.put("j:wall", "Stem walls' level bars at the junction", LAP, there > 0 ? lap / there : 9.99, "size", `Stem wall ${use_.size} bars lap ${n2(Math.max(0, there))} in past the other wall's face and need ${n2(lap)}`);
        t.put("j:wall_area", "Stem walls' corner bars against their level bars", KEEP, bar(mine.horizontal.size).area / mine.horizontal.spacingIn / (bar(use_.size).area / use_.spacingIn), "size", `${use_.size} at ${n2(use_.spacingIn)} in round the junction for ${mine.horizontal.size} at ${n2(mine.horizontal.spacingIn)} in`);
      }
      const rows = Math.ceil(Math.min(v.heightMm, w.heightMm) / 25.4 / use_.spacingIn) + 1;
      add(use_.size, rows, 2 * use_.legIn);
    }
  });
}
/** A strip's worst junction, for the footing it is kept on. */
export function junctionOf(checks: readonly JunctionCheck[], hostId: string): JunctionCheck | null {
  const rank = { over: 3, not_checked: 2, ok: 1, none: 0 } as const;
  return checks.filter((c) => c.between.includes(hostId)).reduce<JunctionCheck | null>((n, c) => (rank[c.status] > (n ? rank[n.status] : -1) ? c : n), null);
}
