// SPDX-License-Identifier: Apache-2.0
import type { SkinFileInfo, SkinFileMove } from "@permitzip/bim-kernel";

/**
 * A figure with a skeleton as a part's own bodies and joints: which bones
 * become bodies, the one to three axes each turns about, and the values that
 * put it where one of the file's movements has it. A part holds so many
 * bodies, so the bones that move the most of it come first, and the others go
 * with the one they hang from.
 */

type Axis = "x" | "y" | "z";
const AXES: readonly Axis[] = ["x", "y", "z"];
/** Outer to inner. Each bone takes the order that keeps its middle turn farthest from a right angle, where two of the three become one. */
const ORDERS: readonly (readonly [number, number, number])[] = [[2, 1, 0], [0, 1, 2], [1, 0, 2], [2, 0, 1], [0, 2, 1], [1, 2, 0]];
/** Degrees. An axis that never turns this far is left out. */
const LEAST_TURN = 1;
/** Millimetres. A turn that carries the farthest thing hanging from its bone less than this is left out. */
const LEAST_SWEEP = 2;
/** Joints a figure takes at most, which leaves some of a part's hundred for what its maker adds. */
const MOST_JOINTS = 70;

/** A turn by columns: `m[c * 3 + r]`. */
type Turn = readonly number[];
const NONE: Turn = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const at = (m: Turn, r: number, c: number) => m[c * 3 + r] ?? 0;

function times(a: Turn, b: Turn): Turn {
  return [0, 1, 2].flatMap((c) => [0, 1, 2].map((r) => at(a, r, 0) * at(b, 0, c) + at(a, r, 1) * at(b, 1, c) + at(a, r, 2) * at(b, 2, c)));
}
/** The turn an axis times its degrees stands for. */
function turnBy(x: number, y: number, z: number): Turn {
  const deg = Math.hypot(x, y, z);
  if (deg < 1e-9) return NONE;
  const [a, b, c] = [x / deg, y / deg, z / deg];
  const [s, k] = [Math.sin((deg * Math.PI) / 180), 1 - Math.cos((deg * Math.PI) / 180)];
  return [1 - k * (b * b + c * c), k * a * b + s * c, k * a * c - s * b, k * a * b - s * c, 1 - k * (a * a + c * c), k * b * c + s * a, k * a * c + s * b, k * b * c - s * a, 1 - k * (a * a + b * b)];
}
/** A turn as three about the axes of `order`, outermost first. Degrees. */
function anglesOf(m: Turn, [i, j, k]: readonly [number, number, number]): [number, number, number] {
  const way = (j - i + 3) % 3 === 1 ? 1 : -1;
  const deg = 180 / Math.PI;
  return [
    Math.atan2(-way * at(m, j, k), at(m, k, k)) * deg,
    Math.asin(Math.min(1, Math.max(-1, way * at(m, i, k)))) * deg,
    Math.atan2(-way * at(m, i, j), at(m, i, i)) * deg,
  ];
}
/** The same turn said the way that is nearest `before`, so nothing spins round between two positions. */
function nearest(angles: readonly [number, number, number], before: readonly number[]): [number, number, number] {
  const near = (v: number, to: number) => v + 360 * Math.round((to - v) / 360);
  const other = [angles[0] + 180, 180 - angles[1], angles[2] + 180] as const;
  const [a, b] = [angles, other].map((set) => [near(set[0], before[0] ?? 0), near(set[1], before[1] ?? 0), near(set[2], before[2] ?? 0)] as [number, number, number]);
  const far = (set: readonly number[] | undefined) => (set ?? []).reduce((sum, v, n) => sum + Math.abs(v - (before[n] ?? 0)), 0);
  return b && far(b) < far(a) ? b : (a ?? [0, 0, 0]);
}

export interface FigureJoint {
  readonly id: string;
  readonly from: string;
  readonly kind: "revolute" | "prismatic";
  readonly at: readonly [x: number, y: number, z: number];
  readonly along: Axis;
  /** The parameter that drives it: its name, what it is called and how far it goes. */
  readonly param: string;
  readonly label: string;
  readonly least: number;
  readonly most: number;
}
export interface Figure {
  readonly joints: readonly FigureJoint[];
  /** The body each bone that became one goes with. */
  readonly bodies: Readonly<Record<string, string>>;
  /** For each movement asked for, the values at each position. */
  readonly poses: readonly (readonly Readonly<Record<string, number>>[])[];
}

/** `moves` as a part's joints. `ground` is the part's own frame. `always`: bones to make bodies of whether or not they move. */
export function figureOf(info: Pick<SkinFileInfo, "bones" | "bounds">, moves: readonly SkinFileMove[], always: readonly string[] = [], ground = "ground"): Figure {
  const { bones } = info;
  const words = new Set<string>([ground]);
  const ids = bones.map(({ name }) => {
    const word = (name.replace(/^.*:/, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "bone").slice(0, 32);
    const start = /^[a-z]/.test(word) ? word : `b_${word}`;
    let id = start;
    for (let n = 2; words.has(id); n++) id = `${start}_${n}`;
    words.add(id);
    return id;
  });
  /** How far the farthest thing that hangs from each bone is. */
  const reach = bones.map(() => 60);
  bones.forEach((bone) => {
    for (let above = bone.parent; above >= 0; above = bones[above]?.parent ?? -1) {
      const from = bones[above]?.at ?? bone.at;
      reach[above] = Math.max(reach[above] ?? 0, 60 + Math.hypot(bone.at[0] - from[0], bone.at[1] - from[1], bone.at[2] - from[2]));
    }
  });
  const byBone = moves.map((m) => new Map(m.turns.map((t) => [t.bone, t.by])));
  // A toe that doesn't bend goes through the floor, which shows more than the same distance anywhere else.
  const lowest = Math.min(...bones.map((bone) => bone.at[2]));
  const farther = (deg: number, i: number) => ((deg * Math.PI) / 180) * (reach[i] ?? 0) * ((bones[i]?.at[2] ?? 0) - lowest < 80 ? 2 : 1);
  const sweep = bones.map((_, i) => {
    let most = 0;
    for (const turns of byBone) {
      const by = turns.get(i) ?? [];
      for (let k = 0; k < by.length; k += 3) most = Math.max(most, Math.hypot(by[k] ?? 0, by[k + 1] ?? 0, by[k + 2] ?? 0));
    }
    return farther(most, i);
  });
  const asked = new Set(always);
  const center = moves[0]?.center;
  const must = (i: number) => asked.has(bones[i]?.name ?? "") || i === center;
  // The middle is told from where the file stands it, so what is above it turns it in one go.
  const higher = new Set<number>();
  for (let above = bones[center ?? -1]?.parent ?? -1; above >= 0; above = bones[above]?.parent ?? -1) higher.add(above);
  // Every turn that carries something farther than this has a joint, and the smaller ones are left out: as fine as the joints there are allow.
  const upTo = (least: number) => build(new Set(bones.flatMap((_, i) => (!higher.has(i) && (must(i) || (sweep[i] ?? 0) >= least) ? [i] : []))), least);
  let figure = upTo(LEAST_SWEEP);
  if (figure.joints.length <= MOST_JOINTS) return figure;
  let [fine, rough] = [LEAST_SWEEP, Math.max(LEAST_SWEEP, ...sweep.filter(Number.isFinite)) + 1];
  figure = upTo(rough);
  while (rough - fine > 0.5) {
    const least = (fine + rough) / 2;
    const next = upTo(least);
    if (next.joints.length <= MOST_JOINTS) { figure = next; rough = least; }
    else fine = least;
  }
  return figure;

  function build(kept: ReadonlySet<number>, least: number): Figure {
    const joints: FigureJoint[] = [];
    const bodies: Record<string, string> = {};
    const poses = moves.map((m) => Array.from({ length: m.shift.length / 3 }, (): Record<string, number> => ({})));
    const add = (joint: Omit<FigureJoint, "least" | "most">, values: readonly (readonly number[])[], to: number) => {
      const list = values.flat().map((v) => Math.round(v * to) / to + 0);
      joints.push({ ...joint, least: Math.min(0, ...list), most: Math.max(0, ...list) });
      values.forEach((one, m) => one.forEach((v, p) => { const pose = poses[m]?.[p]; if (pose) pose[joint.param] = Math.round(v * to) / to + 0; }));
    };
    bones.forEach((bone, i) => {
      if (!kept.has(i)) return;
      const id = ids[i] ?? "";
      // What lies between it and the body it hangs from turns with it.
      const chain = [i];
      let above = bone.parent;
      while (above >= 0 && !kept.has(above)) { chain.unshift(above); above = bones[above]?.parent ?? -1; }
      const turns = moves.map((m, n) => Array.from({ length: m.shift.length / 3 }, (_, p) => chain.reduce<Turn>((all, b) => {
        const by = byBone[n]?.get(b);
        return by ? times(all, turnBy(by[p * 3] ?? 0, by[p * 3 + 1] ?? 0, by[p * 3 + 2] ?? 0)) : all;
      }, NONE)));
      const farthest = (list: readonly (readonly number[])[], n: number) => list.reduce((most, one) => Math.max(most, Math.abs(one[n] ?? 0)), 0);
      const needed = (deg: number) => deg > LEAST_TURN && farther(deg, i) >= least;
      // The order that needs the fewest joints, then the one that stays farthest from where two become one.
      const best = ORDERS.map((axes) => {
        let before: readonly number[] = [0, 0, 0];
        const angles = turns.map((list) => { before = [0, 0, 0]; return list.map((m) => (before = nearest(anglesOf(m, axes), before))); });
        const all = angles.flat();
        return { axes, angles, joints: [0, 1, 2].filter((n) => needed(farthest(all, n))).length, middle: farthest(all, 1) };
      }).reduce((a, b) => (b.middle < 80 && (b.joints < a.joints || a.middle >= 80 || (b.joints === a.joints && b.middle < a.middle - 5)) ? b : a));
      const { angles } = best;
      const steps: { readonly kind: FigureJoint["kind"]; readonly axis: number; readonly values: number[][] }[] = [];
      if (i === center) for (const axis of [0, 1, 2]) {
        const values = moves.map((m) => Array.from({ length: m.shift.length / 3 }, (_, p) => m.shift[p * 3 + axis] ?? 0));
        if (values.flat().some((v) => Math.abs(v) > 2)) steps.push({ kind: "prismatic", axis, values });
      }
      best.axes.forEach((axis, n) => {
        const values = angles.map((list) => list.map((a) => a[n] ?? 0));
        if (needed(values.flat().reduce((most, v) => Math.max(most, Math.abs(v)), 0))) steps.push({ kind: "revolute", axis, values });
      });
      // A bone asked for that never moves is still a body, for something else to turn.
      if (steps.length === 0) steps.push({ kind: "revolute", axis: 2, values: moves.map((m) => new Array<number>(m.shift.length / 3).fill(0)) });
      let from = above >= 0 ? (ids[above] ?? ground) : ground;
      steps.forEach(({ kind, axis, values }, n) => {
        const along = AXES[axis] ?? "z";
        const body = n === steps.length - 1 ? id : `${id}_${kind === "prismatic" ? "to" : "by"}_${along}`;
        const param = `${id}_${kind === "prismatic" ? "to" : "by"}_${along}`;
        const way = kind === "prismatic" ? { x: "forward", y: "to the left", z: "up" }[along] : { x: "rolls", y: "nods", z: "turns" }[along];
        add({ id: body, from, kind, at: bone.at, along, param, label: `${bone.name.replace(/^.*:/, "")} ${way}`.slice(0, 80) }, values, 10);
        from = body;
      });
      bodies[bone.name] = id;
    });
    return { joints, bodies, poses };
  }
}
