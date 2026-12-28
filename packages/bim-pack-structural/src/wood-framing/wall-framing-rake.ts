// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "@permitzip/bim-kernel";
import { isComplete, isUprightRole, type FramingFinding, type FramingMember, type FramingResult, type FramingSettings, type Lumber } from "./wall-framing-members";

/**
 * A wall whose top slopes: a gable end, a wall under a shed roof, a dormer's cheek. It is framed first as a wall as
 * tall as its highest point, then cut to its top:
 *
 * - The top plates follow the slope, one piece per straight stretch, mitred where the slope changes.
 * - Every upright that reaches the plates is cut to their underside, with the bevel its two edges give.
 * - Headers, sills and jacks stay level. One that doesn't fit under the slope is an error, never cut into.
 *
 * Its corners' and tees' plate laps aren't modelled: the plates of two walls that meet are at different heights there.
 */

/** The wall's top above its base along it, in order, no two at one place. */
export interface RakePoint { readonly u: number; readonly z: number }

const EPS = 0.5;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Height on a line through the points, run on past its ends. */
export function rakeAt(points: readonly RakePoint[], u: number): number {
  let i = 1;
  while (i < points.length - 1 && u > (points[i] as RakePoint).u) i++;
  const [a, b] = [points[i - 1] as RakePoint, points[i] as RakePoint];
  return a.z + ((b.z - a.z) * (u - a.u)) / (b.u - a.u);
}

export function rakeWall(framed: FramingResult, input: { readonly heightMm: number; readonly settings: FramingSettings; readonly unitSystem?: UnitSystem }, top: readonly RakePoint[]): FramingResult {
  const stud = input.settings.studSize as Lumber | null;
  const nTop = input.settings.topPlates;
  const plates = framed.members.filter((m) => m.role === "top_plate");
  if (!stud || !nTop || !plates.length || top.length < 2) return framed;
  const say = (mm: number) => lengthText(mm, input.unitSystem);
  const t = stud.thicknessMm;
  const findings: FramingFinding[] = framed.findings.filter((f) => !["single-top-plate-joints", "gap-over-header"].includes(f.code));
  const members: FramingMember[] = [];
  const flatUnder = input.heightMm - nTop * t;
  const uStart = Math.min(...plates.filter((p) => p.key.startsWith("top-1")).map((p) => p.u0));
  const uEnd = Math.max(...plates.filter((p) => p.key.startsWith("top-1")).map((p) => p.u1));
  const slopeOf = (a: RakePoint, b: RakePoint) => (b.z - a.z) / (b.u - a.u);
  const breaks = [{ u: uStart, z: rakeAt(top, uStart) }, ...top.filter((p) => p.u > uStart + EPS && p.u < uEnd - EPS), { u: uEnd, z: rakeAt(top, uEnd) }];
  /** The lowest the plates' underside is from u0 to u1's own side of any break between them. */
  const underAt = (u: number): number => Math.min(...breaks.slice(1).flatMap((b, i) => {
    const a = breaks[i] as RakePoint;
    if (u < a.u - EPS || u > b.u + EPS) return [];
    const m = slopeOf(a, b);
    return [a.z + m * (u - a.u) - nTop * t * Math.sqrt(1 + m * m)];
  }));
  const lowest = (u0: number, u1: number) => Math.min(underAt(u0), underAt(u1), ...breaks.filter((b) => b.u > u0 && b.u < u1).map((b) => underAt(b.u)));
  const refuse = (m: FramingMember, what: string) => {
    if (!findings.some((f) => f.code === "under-rake" && f.openingId === m.openingId && f.subject === (m.openingId ? undefined : m.key))) {
      findings.push({ code: "under-rake", severity: "error", ...(m.openingId ? { openingId: m.openingId } : { subject: m.key }), message: `${m.openingId ? `Opening ${m.openingId}'s ${what}` : `${m.key}, ${what},`} reaches ${say(m.z1)}, above the underside of the sloped top plates there (${say(lowest(m.u0, m.u1))}): not framed. Lower it, or move it to where the wall is taller.` });
    }
  };
  const headerTops = framed.members.filter((m) => m.role === "header");
  for (const m of framed.members) {
    if (m.role === "top_plate") continue;
    // An opening header can land exactly at flatUnder. It still spans the
    // opening, and jacks and pocket studs must keep their bearing elevations.
    const upright = isUprightRole(m.role) && m.role !== "jack_stud" && m.role !== "pocket_stud" && Math.abs(m.z1 - flatUnder) <= EPS;
    if (!upright) {
      if (m.z1 > lowest(m.u0, m.u1) + EPS) { refuse(m, m.role.replace("_", " ")); continue; }
      members.push(m);
      continue;
    }
    const tops: [number, number] = [r1(underAt(m.u0)), r1(underAt(m.u1))];
    if (Math.min(...tops) - m.z0 < t) {
      const header = m.role === "cripple" && headerTops.some((h) => h.openingId === m.openingId && Math.abs(h.z1 - m.z0) < 1);
      findings.push({ code: header ? "gap-over-header" : "rake-low-end", severity: "info", subject: m.key, ...(m.openingId ? { openingId: m.openingId } : {}), message: `${m.key} is left out where the slope leaves it under ${say(t)}: ${header ? "fill the gap over the header per detail (not modelled)." : "the sloped plates come down to the bottom plate there."}` });
      continue;
    }
    members.push({ ...m, lengthMm: r1(Math.max(...tops) - m.z0), z1: Math.max(...tops), ...(Math.abs(tops[0] - tops[1]) > 0.1 ? { tops } : {}) });
  }
  // The plates, lowest first, each piece mitred at a break in the slope.
  for (let c = 0; c < nTop; c++) {
    breaks.slice(1).forEach((b, i) => {
      const a = breaks[i] as RakePoint;
      const m = slopeOf(a, b);
      const thick = t * Math.sqrt(1 + m * m);
      const tops: [number, number] = [r1(a.z - (nTop - 1 - c) * thick), r1(b.z - (nTop - 1 - c) * thick)];
      const like = plates[0] as FramingMember;
      members.push({ key: `top-${c + 1}-rake-${i + 1}`, role: "top_plate", size: stud.label, lengthMm: r1((b.u - a.u) * Math.sqrt(1 + m * m) + Math.abs(m) * t), u0: r1(a.u), u1: r1(b.u), v0: like.v0, v1: like.v1, z0: r1(Math.min(...tops) - thick), z1: Math.max(...tops), tops, dropMm: r1(thick) });
    });
  }
  const splices = input.settings.details?.splices;
  if (splices && (splices.lower.length || splices.upper.length)) findings.push({ code: "splice-on-rake", severity: "error", message: "The stated top plate splices are for a level plate. This wall's plates slope and are joined only where the slope changes: leave the splices out." });
  if (input.settings.details?.pockets?.some((p) => p.bearingMm + p.depthMm > lowest(p.atMm - p.widthMm / 2, p.atMm + p.widthMm / 2) + EPS)) findings.push({ code: "pocket-on-rake", severity: "error", message: "A beam pocket reaches the sloped top plates: cutting them isn't modelled. Lower the beam, or carry it on a stud pack." });
  findings.push({ code: "raked-plate-joints", severity: "info", message: "The top slopes: the plates' laps over the walls it meets, and how the sloped plates are held at their ends, aren't modelled. Detail them." });
  return { ...framed, members, findings, complete: isComplete(findings), assumptions: [...framed.assumptions, "The top plates follow the wall's slope; uprights are cut to their underside."] };
}
