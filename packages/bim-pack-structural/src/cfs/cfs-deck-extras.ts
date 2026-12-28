// SPDX-License-Identifier: Apache-2.0
import type { CfsCheck, CfsMethod } from "./cfs-check";
import { CheckList } from "./cfs-check";
import type { CfsDeckDesign } from "./cfs-deck-settings";
import { cfsGross, type CfsShape } from "./cfs-section";
import { placeLoads } from "./cfs-spans";
import { CFS_E, serviceInertia, type CfsHole } from "./cfs-strength";

/** Two checks a floor or roof asks of a member besides its strength: what ties a pair together, and how a floor moves under a step. */

export interface PairLoads {
  /** The shortest length between supports, in. */
  readonly spanIn: number;
  /** The heaviest line load anywhere on the pair, plf, and the largest load or reaction at one place, lb: both for the two sections together. */
  readonly uniformPlf: number;
  readonly atOnePlaceLb: number;
}

/**
 * Fasteners between two C-sections back to back, S100-16 I1.1. Each half is loaded off its shear center and would twist
 * alone, so the fasteners pull the two together: over their spacing for a line load, taken three times over as the
 * standard asks, and at the nearest one alone for a load at one place, which is taken to bear on less than a spacing.
 */
export function checkPairTies(shape: CfsShape, ties: NonNullable<CfsDeckDesign["pairTies"]>, l: PairLoads, method: CfsMethod): readonly CfsCheck[] {
  const list = new CheckList(method);
  const m = cfsGross(shape).mIn;
  const [g, T] = [ties.gaugeIn, ties.tensionLb];
  if (g >= shape.depthIn) {
    list.open("pair_spacing", "Fastener spacing between the webs", `Two rows ${g} in apart do not fit a ${shape.depthIn} in web.`, "I1.1", null, "in", "unsupported");
    return list.checks;
  }
  const byLoad = l.uniformPlf > 0 ? (2 * g * T) / (m * ((3 * l.uniformPlf) / 12)) : Infinity;
  list.sum("pair_spacing", "Fastener spacing between the webs", ties.spacingIn, Math.min(l.spanIn / 6, byLoad), "I1.1", `the lesser of a sixth of the span and what three times the line load allows, strength from ${ties.source}`, "in");
  list.sum("pair_tension", "Fastener nearest a load at one place", (l.atOnePlaceLb * m) / (2 * g), T, "I1.1", `${m.toFixed(3)} in from the shear center to the web, rows ${g} in apart, strength from ${ties.source}`, "lbf");
  return list.checks;
}

export interface StepOn { readonly spansFt: readonly number[]; readonly leftFt: number; readonly rightFt: number; readonly count: number; /** Width of floor it carries, ft. */ readonly widthFt: number; readonly hole?: CfsHole; /** It stands on something that moves with it. */ readonly onBeams: boolean }

const GRAVITY = 386.09;

/**
 * How one joist moves under a person, against the limits the engineer states: its own deflection under a load at mid-span,
 * and the lowest natural frequency of a simple span carrying the stated weight. Mechanics of a single member on supports
 * that stay still. The limits, and the share one joist takes, are the engineer's. No standard's criterion is built in.
 */
export function checkStep(shape: CfsShape, v: NonNullable<CfsDeckDesign["vibration"]>, on: StepOn, method: CfsMethod): readonly CfsCheck[] {
  const list = new CheckList(method);
  const lengths = [...(on.leftFt ? [on.leftFt] : []), ...on.spansFt, ...(on.rightFt ? [on.rightFt] : [])];
  const breaks = lengths.reduce<number[]>((at, x) => [...at, (at[at.length - 1] ?? 0) + x * 12], [0]);
  const supports = breaks.slice(on.leftFt ? 1 : 0, on.rightFt ? -1 : undefined);
  if (v.deflection) {
    const d = v.deflection;
    // At each span's middle and each free end in turn: the worst place to step.
    const places = lengths.map((x, i) => (i === 0 && on.leftFt ? 0 : i === lengths.length - 1 && on.rightFt ? (breaks[i + 1] ?? 0) : (breaks[i] ?? 0) + x * 6) / 12);
    let most = 0;
    for (const atFt of places) {
      const [r] = placeLoads(breaks, supports, { steadyPlf: 0, patternPlf: 0, points: [{ atFt, loadLb: d.pointLb * d.share }] }, 1, on.count);
      if (!r) continue;
      const moment = Math.max(...r.stations.map((p) => Math.abs(p.moment)));
      most = Math.max(most, Math.max(...r.stations.map((p) => Math.abs(p.sag))) / (CFS_E * serviceInertia(shape, moment, on.hole)));
    }
    if (most > 0) list.sum("step", "Movement under a step", most, d.mostIn, "Stated limit", `${d.pointLb} lb at the worst place, ${d.share === 1 ? "all on this joist" : `${Math.round(d.share * 100)}% of it on this joist`}, its supports still. Limit from ${v.source}`, "in");
    else list.open("step", "Movement under a step", "The member can't be worked out as described.", "Stated limit", null, "in");
  }
  if (v.frequency) {
    const f = v.frequency;
    const [span] = on.spansFt;
    if (span === undefined || on.spansFt.length > 1 || on.leftFt || on.rightFt || on.onBeams || on.widthFt <= 0) {
      list.open("frequency", "Natural frequency", on.onBeams ? "It stands on a beam or girder that moves with it. Work the floor out as a whole." : "Worked out for one span on two supports only. Work the floor out as a whole.", "Stated limit", null, "Hz");
    } else {
      const L = span * 12;
      const perIn = (f.weightPsf * on.widthFt) / 12 / 1000;
      const inertia = on.count * serviceInertia(shape, (perIn * L ** 2) / 8 / on.count, on.hole);
      const hz = (Math.PI / 2) * Math.sqrt((GRAVITY * CFS_E * inertia) / (perIn * L ** 4));
      list.checks.push({ key: "frequency", label: "Natural frequency", status: hz >= f.leastHz ? "ok" : "over", demand: f.leastHz, capacity: hz, unit: "Hz", ratio: f.leastHz / hz, clause: "Stated limit", how: `one simple span with ${f.weightPsf} psf on it, no help from the deck. Limit from ${v.source}` });
    }
  }
  return list.checks;
}
