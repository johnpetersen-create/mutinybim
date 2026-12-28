// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, levelOf, segmentSpansInOutline, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { z } from "zod";
import { barSizeSchema as aciBarSchema, developmentLength, PHI_BEARING } from "../aci-concrete";
import { drawnFootingThicknessMm, footingPlanOutline, footingTopMm } from "../bodies";
import { readFootingSteps } from "../footing-outline";
import { overFooting } from "../stem-walls";
import { done, f0, f2, non, open, pos, upTo, words, type MasonryCheck, type MasonryResult } from "./masonry-strength";
import { barSizeSchema, rebarOf } from "./masonry-units";

/**
 * How a masonry wall's dowels hold in the concrete under it, to ACI 318-19:
 * room for them over the cover, straight or hooked development in tension,
 * development in compression where they carry it, bearing of the wall on the
 * concrete, shear across the joint, and clashes with the footing's own modeled bars. The footing's own
 * bending, shear and soil bearing belong to the footing's calculation.
 */

const ACI = "ACI 318-19";
const cite = (c: MasonryCheck, clause: string): MasonryCheck => ({ ...c, clause: clause ? `${ACI} ${clause}` : "Fit" });

/** Development of a standard hook in tension, 25.4.3.1 with the factors of 25.4.3.2: uncoated bars to No. 11, no ties counted. `sideCoverIn`: clear, across the hook's plane. */
export function hookDevelopmentIn(size: number, fyPsi: number, fcPsi: number, lambda: number, spacingIn: number, sideCoverIn: number): { readonly ldh: number; readonly psiR: number; readonly psiO: number; readonly psiC: number } {
  const db = rebarOf(size)?.diameterIn ?? Infinity;
  const psiR = spacingIn >= 6 * db - 1e-9 ? 1 : 1.6, psiO = sideCoverIn >= 6 * db - 1e-9 ? 1 : 1.25, psiC = fcPsi < 6000 ? fcPsi / 15_000 + 0.6 : 1;
  const raw = ((fyPsi * psiR * psiO * psiC) / (55 * lambda * Math.min(100, Math.sqrt(fcPsi)))) * db ** 1.5;
  return { ldh: Math.max(raw, 8 * db, 6), psiR, psiO, psiC };
}
/** Development in compression, 25.4.9.2, with no confining ties counted. */
export function compressionDevelopmentIn(size: number, fyPsi: number, fcPsi: number, lambda: number): number {
  const db = rebarOf(size)?.diameterIn ?? Infinity;
  return Math.max((fyPsi * db) / (50 * lambda * Math.min(100, Math.sqrt(fcPsi))), 0.0003 * fyPsi * db, 8);
}

export const masonryFootingDowelSchema = z.strictObject({
  dowel: barSizeSchema, hooked: z.boolean().default(false),
  fyPsi: pos.min(40_000).max(60_000), fcPsi: pos.min(2500).max(10_000),
  /** 1.0 for normalweight concrete, 0.75 for lightweight. */
  lambda: pos.min(0.75).max(1).default(1),
  /** Into the footing, to the bar's end or to the outside of its hook. */
  embedIn: pos.max(60), thicknessIn: pos.max(240), coverIn: pos.min(0.75).max(12),
  /** The nearest other dowel, and the nearest edge of the footing, centre to centre and centre to edge. */
  spacingIn: pos, edgeIn: pos,
  /** From a hooked dowel to the footing's edge the way its hook runs. */
  hookRoomIn: pos.optional(),
  /** The dowels carry compression too. No wall check here counts bars in compression. */
  compression: z.boolean().default(false),
  /** Factored load the wall puts on each foot of the footing, and the net area it bears on. */
  bearing: z.strictObject({ axialPlf: non, areaIn2: pos }).optional(),
  /** Factored shear across the wall on each foot of the joint, the dowels' area crossing it, and the masonry's strength. */
  shear: z.strictObject({ shearPlf: non, dowelIn2PerFt: pos, areaIn2: pos, fmPsi: pos }).optional(),
  /** The footing's modeled bars, and those a dowel runs through. Left out: none are modeled. */
  bars: z.strictObject({ modeled: z.number().int().min(1), clashes: z.array(words).max(200) }).optional(),
  source: words,
});
export type MasonryFootingDowelInput = z.input<typeof masonryFootingDowelSchema>;

export function checkMasonryFootingDowels(i: z.output<typeof masonryFootingDowelSchema>): MasonryResult | { readonly refused: string } {
  const bar = rebarOf(i.dowel);
  const aci = aciBarSchema.safeParse(`#${i.dowel}`);
  if (!bar || !aci.success) return { refused: `No. ${i.dowel} is not a bar size.` };
  const db = bar.diameterIn;
  const checks: MasonryCheck[] = [
    cite(upTo("footing_depth", "Dowels: room in the footing over its cover", "strength", i.embedIn, i.thicknessIn - i.coverIn, "in", "", `The footing is ${f2(i.thicknessIn)} in thick and ${f2(i.coverIn)} in of it is cover.`), "20.5.1"),
  ];
  if (i.hooked) {
    const h = hookDevelopmentIn(i.dowel, i.fyPsi, i.fcPsi, i.lambda, i.spacingIn, i.edgeIn - db / 2);
    checks.push(cite(upTo("footing_tension", "Dowels: hooked development in the footing", "strength", h.ldh, i.embedIn, "in", "", `For the bar's whole yield strength. Factors: confinement ${h.psiR}, location ${h.psiO}, concrete ${h.psiC.toFixed(3)}. ${i.source}.`), "25.4.3.1"));
    checks.push(i.hookRoomIn === undefined ? cite(open("hook_room", "Dowels: room for the hook in plan", "detailing", "in", "", "State the distance to the footing's edge the way the hook runs."), "25.3.1")
      : cite(upTo("hook_room", "Dowels: room for the hook in plan", "detailing", 16 * db + i.coverIn, i.hookRoomIn, "in", "", "A bend of 4 bar diameters, 12 more straight past it, and the cover."), "25.3.1"));
  } else {
    const l = developmentLength(aci.data, i.fyPsi, i.fcPsi, i.lambda, i.edgeIn, i.spacingIn);
    checks.push(cite(upTo("footing_tension", "Dowels: straight development in the footing", "strength", l.ld, i.embedIn, "in", "", `For the bar's whole yield strength, with (cb + Ktr)/db of ${f2(l.confinement)}. ${i.source}.`), "25.4.2.4"));
  }
  if (i.compression) {
    // A hook is not counted in compression, so only the straight part above its bend is.
    const straight = i.embedIn - (i.hooked ? 4 * db : 0);
    checks.push(cite(upTo("footing_compression", "Dowels: development in compression", "strength", compressionDevelopmentIn(i.dowel, i.fyPsi, i.fcPsi, i.lambda), straight, "in", "", i.hooked ? "The length over the hook's bend. The hook itself is not counted." : "Straight bars, no ties counted."), "25.4.9.2"));
  }
  if (i.bearing) checks.push(cite(upTo("footing_bearing", "Wall bearing on the footing's concrete", "strength", i.bearing.axialPlf, PHI_BEARING * 0.85 * i.fcPsi * i.bearing.areaIn2, "lbf", "", `Each foot, over the wall's net area of ${f2(i.bearing.areaIn2)} in2. No gain is taken for the wider footing.`), "22.8.3.2"));
  else checks.push(cite(open("footing_bearing", "Wall bearing on the footing's concrete", "strength", "lbf", "", "State the factored load each foot of wall puts on the footing."), "22.8.3.2"));
  // The wall's load down is left out of the clamping force: it may lift.
  if (i.shear) {
    const mu = 0.6 * (i.lambda < 1 ? Math.min(i.lambda, 0.85) : 1), weak = Math.min(i.fcPsi, i.shear.fmPsi);
    checks.push(cite(upTo("footing_shear", "Shear across the wall at its base", "strength", i.shear.shearPlf, 0.75 * Math.min(mu * i.shear.dowelIn2PerFt * i.fyPsi, Math.min(0.2 * weak, 800) * i.shear.areaIn2), "lbf", "", `Each foot, by shear friction on the dowels with a coefficient of ${f2(mu)}, for a footing top that is clean and not roughened. The weaker of the two strengths, ${f0(weak)} psi, sets the cap.`), "22.9.4"));
  } else checks.push(cite(open("footing_shear", "Shear across the wall at its base", "strength", "lbf", "", "State the factored shear each foot of wall puts on the footing."), "22.9.4"));
  if (!i.bars) checks.push(cite(open("footing_clash", "Dowels against the footing's bars", "detailing", "1", "", "No bars are modeled in the footing, so nothing can be said about a clash with them."), ""));
  else checks.push(cite(upTo("footing_clash", "Dowels against the footing's bars", "detailing", i.bars.clashes.length, 0, "1", "", i.bars.clashes.length ? `In the same place: ${i.bars.clashes.slice(0, 4).join("; ")}${i.bars.clashes.length > 4 ? ` and ${i.bars.clashes.length - 4} more` : ""}. Move the dowels or the bars.` : `${f0(i.bars.modeled)} modeled bars, and no dowel runs through one.`), ""));
  return done(checks, {});
}

type P3 = readonly [number, number, number];
export interface Rod { readonly id: string; readonly a: P3; readonly b: P3; readonly r: number }
/** Least distance between two straight rods' axes. */
export function rodGap(p: Rod, q: Rod): number {
  const sub = (x: P3, y: P3): P3 => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const dot = (x: P3, y: P3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const [d1, d2, r] = [sub(p.b, p.a), sub(q.b, q.a), sub(p.a, q.a)];
  const [a, e, f, c, b] = [dot(d1, d1), dot(d2, d2), dot(d2, r), dot(d1, r), dot(d1, d2)];
  const den = a * e - b * b;
  let s = den > 1e-9 * a * e ? clamp((b * f - c * e) / den) : 0;
  let t = e > 0 ? (b * s + f) / e : 0;
  if (t < 0 || t > 1) { t = clamp(t); s = a > 0 ? clamp((b * t - c) / a) : 0; }
  const at: P3 = [r[0] + d1[0] * s - d2[0] * t, r[1] + d1[1] * s - d2[1] * t, r[2] + d1[2] * s - d2[2] * t];
  return Math.sqrt(dot(at, at));
}

/** A footing as its dowels see it: in the wall's own frame, mm, with z from the wall's base. */
export interface MasonryFootingRead { readonly id: string; readonly thicknessMm: number | null; readonly outline: readonly (readonly [number, number])[]; readonly stepped: boolean; /** A stepped bottom: each depth and the part of the footing at least that deep. Null where the stored steps can't be read. */ readonly depths: readonly { readonly thicknessMm: number; readonly outlines: readonly (readonly (readonly [number, number])[])[] }[] | null; readonly rods: readonly Rod[] }
const bars = new WeakMap<object, readonly BimElement[]>();
export function footingRead(elements: Readonly<Record<string, BimElement>>, footing: BimElement, local: (p: Vec2) => readonly [number, number]): MasonryFootingRead | null {
  const outline = footingPlanOutline(footing), top = footingTopMm(elements, footing);
  if (!outline || top === null) return null;
  const thicknessMm = drawnFootingThicknessMm(elements, footing);
  let all = bars.get(elements);
  if (!all) { all = elementsOfKind(elements, "component").filter((e) => e.classId === "struct.rebar"); bars.set(elements, all); }
  const rods: Rod[] = [];
  for (const el of all) {
    if (el.kind !== "component" || el.placement?.kind !== "point") continue;
    const z = (levelOf(elements, el)?.elevationMm ?? 0) + el.placement.offsetMm - top;
    if (z > 1 || z < -(thicknessMm ?? Infinity) - 1) continue;
    const turn = (el.rotationDeg * Math.PI) / 180, half = el.size.x / 2;
    const dx = half * Math.cos(turn), dy = half * Math.sin(turn);
    const a = { x: el.position.x - dx, y: el.position.y - dy }, b = { x: el.position.x + dx, y: el.position.y + dy };
    // A continuous bar can cross several footing segments with its centre in only one.
    if (!overFooting(outline, el.position) && !segmentSpansInOutline(outline, a, b).length) continue;
    const end = (point: Vec2): P3 => { const [u, v] = local(point); return [u, v, z]; };
    rods.push({ id: el.id, a: end(a), b: end(b), r: el.size.y / 2 });
  }
  const steps = "values" in footing ? readFootingSteps(footing.values) : { kind: "none" as const };
  // A step's corners are in the footing's own frame.
  const turned = "rotationDeg" in footing ? (footing.rotationDeg * Math.PI) / 180 : 0, at = "position" in footing ? footing.position : { x: 0, y: 0 };
  const place = (p: Vec2): readonly [number, number] => local({ x: at.x + p.x * Math.cos(turned) - p.y * Math.sin(turned), y: at.y + p.x * Math.sin(turned) + p.y * Math.cos(turned) });
  const depths = steps.kind === "ok" ? steps.steps.map((s) => ({ thicknessMm: s.thicknessMm, outlines: s.outlines.map((o) => o.map(place)) })) : steps.kind === "none" ? [] : null;
  return { id: footing.id, thicknessMm, outline: outline.map(local), stepped: steps.kind !== "none", depths, rods: rods.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/** How deep the footing is at a point with this much concrete round it: a dowel near a step counts the shallower side. Null where it can't be read. */
export function footingDepthMm(f: MasonryFootingRead, p: readonly [number, number], clearMm: number): number | null {
  if (!f.stepped) return f.thicknessMm;
  if (!f.depths?.length) return null;
  const inside = (o: readonly (readonly [number, number])[]) => { let is = false; for (const [i, a] of o.entries()) { const b = o[(i + 1) % o.length] ?? a; if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) is = !is; } return is; };
  return f.depths.reduce<number | null>((deep, d, i) => (i === 0 || d.outlines.some((o) => inside(o) && toEdge(o, p) >= clearMm) ? d.thicknessMm : deep), null);
}

/** Distance from a point to the nearest edge of an outline, or to the first edge met going along +u. */
export function toEdge(outline: readonly (readonly [number, number])[], p: readonly [number, number], alongU = false): number {
  let best = Infinity;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] ?? a;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    if (alongU) {
      if (Math.abs(dy) < 1e-9 || (p[1] - a[1]) * (p[1] - b[1]) > 0) continue;
      const u = a[0] + (dx * (p[1] - a[1])) / dy - p[0];
      if (u > 0) best = Math.min(best, u);
    } else {
      const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]));
    }
  }
  return best;
}
