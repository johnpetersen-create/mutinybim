// SPDX-License-Identifier: Apache-2.0
import { applyMat4, type ResolvedBody } from "@permitzip/bim-kernel";
import { qty, type Quantity } from "@permitzip/bim-units";

/**
 * How hard a jointed arm works while it holds still: an excavator, a crane jib,
 * a lift table's lever. The arm is a chain of links in one upright plane. Each
 * link turns on a pin and is held by one ram.
 *
 * It works from the tip to the foot. On each link, moments about the pin give
 * the ram's force, and what is left over is the pin's. A cut through a box adds
 * up everything beyond it, and beam theory turns that into stress.
 *
 * Bodies come in the pose they are drawn in, so the numbers and the picture
 * can't disagree. Inside this file lengths are mm, forces N and stresses MPa.
 */

/** What the numbers leave out. Show it wherever they are shown. */
export const ARM_STRESS_CAVEAT =
  "Beam stress, held still, with the load hanging free. Leaves out the weight of the rams and hangers, hydraulic limits, brackets, welds, pins, shock, slewing, buckling, fatigue and tipping. Sampled every 50 mm. Not a rating.";

/** A point beside the arm, mm in the part's frame as drawn (every joint at 0), as a joint's axis is written: y ahead, z up. */
export type ArmPoint = readonly [y: number, z: number];

export interface ArmRam {
  readonly name: string;
  /** Its eye on the link before this one, or on the house for the first link. */
  readonly base: ArmPoint;
  /** Its eye on this link. */
  readonly eye: ArmPoint;
  /** How many work side by side. Absent: one. */
  readonly count?: number | undefined;
  /** Each one's bore and rod diameters. With both, the answer has the oil's pressure. */
  readonly boreMm?: number | undefined;
  readonly rodMm?: number | undefined;
}

/** A welded steel box: two webs, and two flanges the full width. */
export interface ArmBox {
  readonly widthMm: number;
  readonly depthMm: number;
  readonly webMm: number;
  readonly flangeMm: number;
  /** Where the box starts and stops along the path, when it isn't all of it. Stress is read only here. The weight still counts the whole path. */
  readonly fromMm?: number | undefined;
  readonly toMm?: number | undefined;
}

/**
 * One link of the arm.
 *
 * The cut rule, for anyone checking these numbers another way:
 * 1. A place is measured along the link's path, from its first point.
 * 2. Every force on a link enters at the point of the path closest to where it
 *    acts. For an eye beside a straight run, that is square to the run. Past an
 *    end, it is that end.
 * 3. A cut is square to its run. It adds up everything beyond it, toward the
 *    last point: the forces that enter beyond, and the weight of the path beyond.
 * 4. Each force keeps its real line of action. Its moment is taken from the real
 *    eye to the middle of the cut, so N, V and M all jump where a ram enters.
 * 5. Where a force enters, and at a knee, there are two sides to read. The peak
 *    is the larger.
 * 6. N is positive in tension. M is the moment of what is beyond, positive when
 *    it turns y toward z. The distance d from the middle is positive toward the
 *    upper face. Then stress = N/A - M·d/I, shear = V·Q/(2·web·I), and together
 *    √(stress² + 3·shear²).
 * 7. Five depths are read: both outer faces, where there is no shear, both
 *    web-to-flange joints, and the middle.
 *
 * Entering at the eye's own y instead moves the peaks by 1 or 2%.
 */
export interface ArmLink {
  readonly name: string;
  /** The part's bodies that make it up. They move as one. The box's own come first, one for each straight run of its path, so a walk can color them. Brackets and pins after that stay plain. */
  readonly bodies: readonly string[];
  /** The pin it turns on, shared with the link before it. */
  readonly pin: ArmPoint;
  /** The middle line of its box, foot to tip. A corner is a knee. */
  readonly path?: readonly ArmPoint[] | undefined;
  readonly ram: ArmRam;
  /** Absent: it is weighed but has no stress. */
  readonly box?: ArmBox | undefined;
  /** Its weight and where that acts, given together. Absent: worked out from the box and path, as steel. */
  readonly massKg?: number | undefined;
  readonly centre?: ArmPoint | undefined;
}

export interface ArmSpec {
  /** The body the first link is pinned to. It may turn about an upright axis. */
  readonly house: string;
  /** The steel's yield, and who says so. */
  readonly yieldMpa: number;
  readonly yieldSource: string;
  /** The stress painted in the hottest color. */
  readonly fullColorMpa: number;
  /** Foot to tip. */
  readonly links: readonly ArmLink[];
  /** What hangs plumb from the last link, and the point it hangs from. */
  readonly load: { readonly body: string; readonly at: ArmPoint; readonly massKg: number };
}

/** Which side of a cut's place to read, where a force enters or the path has a knee: toward the arm's foot, or toward its tip. */
export type ArmSide = "foot" | "tip";

/** What the steel carries across a cut. */
export interface ArmCut {
  /** Along the link. Tension is positive. */
  readonly n: Quantity<"force">;
  /** Square to the link, toward its upper face. */
  readonly v: Quantity<"force">;
  /** Of everything beyond the cut, positive when it turns y toward z. */
  readonly m: Quantity<"moment">;
}

export interface ArmRamAnswer {
  readonly name: string;
  /** Positive: it pushes its two eyes apart. Negative: it pulls them together. All of the rams side by side, added up. */
  readonly push: Quantity<"force">;
  /** The oil's pressure on the side that works, with none on the other. Absent without a bore and a rod. */
  readonly oil?: Quantity<"pressure">;
}

export interface ArmLinkAnswer {
  readonly name: string;
  /** The largest combined stress in its box. Never negative. */
  readonly peak: Quantity<"stress">;
  readonly peakAtMm: number;
  readonly peakSide: ArmSide;
  /** From the middle of the box, positive toward the upper face. */
  readonly peakDepthMm: number;
  /** Where each force enters, along the path. */
  readonly enters: readonly { readonly name: string; readonly atMm: number }[];
  /** A place past an end reads the end. Without a side, it reads toward the tip, and at the last point toward the foot. */
  cut(atMm: number, side?: ArmSide): ArmCut;
  /** Combined stress, `depthMm` from the middle of the box, positive toward the upper face. A place outside the box reads its nearest edge. */
  stress(atMm: number, depthMm: number, side?: ArmSide): Quantity<"stress">;
}

export interface ArmAnswer {
  /** One for each link, foot to tip. */
  readonly rams: readonly ArmRamAnswer[];
  /** The links that have a box, foot to tip. */
  readonly links: readonly ArmLinkAnswer[];
}

const GRAVITY = 9.80665;
const STEEL_KG_PER_MM3 = 7850e-9;
/** A ram whose line passes closer than this to its pin can't hold anything. */
export const MIN_RAM_LEVER_MM = 50;
export const ARM_SAMPLE_MM = 50;
/** Two readings of one point agree within this. */
const SAME_MM = 0.5;
const ROUNDING_MM = 1e-6;

type V2 = readonly [number, number];
type V3 = readonly [number, number, number];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const times = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
/** The turn of `b` about `a`, positive from y toward z. */
const cross = (a: V2, b: V2) => a[0] * b[1] - a[1] * b[0];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A force on a link: where it really acts, and what it is, N. */
interface Force {
  readonly name: string;
  readonly at: V2;
  readonly f: V2;
}
const total = (forces: readonly Force[]): V2 => forces.reduce<V2>((sum, { f }) => add(sum, f), [0, 0]);

/** One straight stretch of a path: its two ends along the path, where it starts and which way it goes. */
interface Run {
  readonly from: number;
  readonly to: number;
  readonly start: V2;
  readonly along: V2;
}

function runsOf(points: readonly V2[]): Run[] {
  const runs: Run[] = [];
  let from = 0;
  let start: V2 | undefined;
  for (const point of points) {
    if (start) {
      const way = sub(point, start);
      const length = Math.hypot(...way);
      runs.push({ from, to: from + length, start, along: times(way, 1 / length) });
      from += length;
    }
    start = point;
  }
  return runs;
}
const lengthOf = (runs: readonly Run[]) => runs.at(-1)?.to ?? 0;

/** How far along the path its closest point to `p` is. */
function closest(runs: readonly Run[], p: V2): number {
  let best = { gap: Infinity, at: 0 };
  for (const { from, to, start, along } of runs) {
    const t = clamp(dot(sub(p, start), along), 0, to - from);
    const gap = Math.hypot(...sub(p, add(start, times(along, t))));
    if (gap < best.gap - ROUNDING_MM) best = { gap, at: from + t };
  }
  return best.at;
}

function sectionOf({ widthMm: b, depthMm: h, webMm: w, flangeMm: t }: ArmBox) {
  const clear = h - 2 * t;
  const inertia = (b * h ** 3 - (b - 2 * w) * clear ** 3) / 12;
  const flangeQ = (b * t * (h - t)) / 2;
  return {
    area: 2 * b * t + 2 * w * clear,
    inertia,
    /** The five depths of the cut rule. */
    depths: [h / 2, clear / 2, 0, -clear / 2, -h / 2],
    /** Shear stress from 1 N of shear, `d` from the middle: in the two webs up to their joints, then across the flange's width, down to none at its face. */
    shear(d: number): number {
      const from = Math.abs(d);
      if (from > clear / 2) return (h ** 2 / 4 - Math.min(from, h / 2) ** 2) / 2 / inertia;
      return (flangeQ + w * ((clear / 2) ** 2 - from ** 2)) / (2 * w * inertia);
    },
  };
}

/** What is wrong with an arm's own data, before any pose. `field` is the place in it. */
export function armProblems(spec: ArmSpec): { field: string; message: string }[] {
  const problems: { field: string; message: string }[] = [];
  const names = new Set<string>();
  // Each body has one pose. Sharing an id would make a lookup silently use the first transform.
  const bodies = new Set([spec.house]);
  const claim = (id: string, field: string) => {
    if (bodies.has(id)) problems.push({ field, message: `The arm uses body ${id} more than once; give each moving piece its own body` });
    bodies.add(id);
  };
  spec.links.forEach(({ name, bodies: ids, ram, box, path, massKg, centre }, i) => {
    ids.forEach((id, j) => claim(id, `links.${i}.bodies.${j}`));
    const say = (field: string, message: string) => problems.push({ field: `links.${i}${field && `.${field}`}`, message });
    for (const [field, own] of [["name", name], ["ram.name", ram.name]] as const) {
      if (names.has(own)) say(field, `Two things on the arm are called ${own}; give each its own name`);
      names.add(own);
    }
    if ((ram.boreMm === undefined) !== (ram.rodMm === undefined)) say("ram", `${ram.name} needs both a bore and a rod diameter, or neither`);
    else if (ram.boreMm !== undefined && ram.rodMm !== undefined && ram.rodMm >= ram.boreMm) say("ram.rodMm", `${ram.name}'s rod doesn't fit in its bore`);
    if ((massKg === undefined) !== (centre === undefined)) say("massKg", `${name} needs both its weight and where that acts, or neither`);
    if (massKg === undefined && !(box && path)) say("", `${name} needs a box and a path to work out its weight, or its weight and where that acts`);
    // Even an unboxed link's path is read by the solver, so it must be usable.
    if (path?.some((p, at) => at > 0 && Math.hypot(...sub(p, path[at - 1] ?? p)) < 1)) {
      say("path", `${name}'s path has two points in the same place`);
      return;
    }
    if (!box) return;
    if (!path) {
      say("path", `${name} has a box but no path for it to follow`);
      return;
    }
    if (box.webMm * 2 >= box.widthMm || box.flangeMm * 2 >= box.depthMm) say("box", `${name}'s plates are too thick for its box`);
    const length = lengthOf(runsOf(path));
    const { fromMm = 0, toMm = length } = box;
    if (fromMm >= toMm || toMm > length + SAME_MM) say("box", `${name}'s box must start before it stops, both within its path`);
  });
  claim(spec.load.body, "load.body");
  return problems;
}

type ArmBody = Pick<ResolvedBody, "id" | "transform">;
class NoAnswer extends Error {}

/** Reads points of the part's bodies where they are now, seen side-on from the house, whichever way that faces. */
function sideView(house: ArmBody["transform"], bodies: readonly ArmBody[]) {
  const across: V3 = [house[0], house[1], house[2]];
  const ahead: V3 = [house[4], house[5], house[6]];
  const up: V3 = [house[8], house[9], house[10]];
  if (Math.abs(across[2]) > 1e-6) throw new NoAnswer("The machine leans sideways, and this reads an arm that stands upright");
  const place = (body: string, [y, z]: ArmPoint): V2 => {
    const own = bodies.find(({ id }) => id === body);
    if (!own) throw new NoAnswer(`The part has no body called ${body}`);
    const at = applyMat4(own.transform, [0, y, z]);
    const seen = (axis: V3) => (at[0] - house[12]) * axis[0] + (at[1] - house[13]) * axis[1] + (at[2] - house[14]) * axis[2];
    if (Math.abs(seen(across)) > SAME_MM) throw new NoAnswer(`${body} has moved out of the arm's plane`);
    return [seen(ahead), seen(up)];
  };
  /** One point that every one of these bodies carries. */
  const shared = (owners: readonly string[], point: ArmPoint, what: string): V2 => {
    const [first, ...rest] = owners.map((body) => place(body, point));
    if (!first) throw new NoAnswer(`${what} is on no body`);
    if (rest.some((p) => Math.hypot(...sub(p, first)) > SAME_MM)) throw new NoAnswer(`${what} has come apart: ${owners.join(" and ")} put it in different places`);
    return first;
  };
  return { shared, weight: (kg: number): V2 => times([-ahead[2], -up[2]], kg * GRAVITY) };
}

/** A posed link with a box, and everything that acts on it. */
interface Beam {
  readonly name: string;
  readonly box: ArmBox;
  readonly runs: readonly Run[];
  readonly forces: readonly Force[];
  /** Its own weight spread along its path, N on each mm. */
  readonly perMm: V2;
}

function readBeam({ name, box, runs, forces, perMm }: Beam): ArmLinkAnswer {
  const section = sectionOf(box);
  const length = lengthOf(runs);
  const boxFrom = box.fromMm ?? 0;
  const boxTo = Math.min(box.toMm ?? length, length);
  const entering = forces.map((force) => ({ ...force, atMm: closest(runs, force.at) }));

  const across = (where: number, asked?: ArmSide) => {
    const at = clamp(where, 0, length);
    const side = asked ?? (at > length - ROUNDING_MM ? "foot" : "tip");
    const run = side === "tip" ? runs.findLast((r) => r.from <= at + ROUNDING_MM) : runs.find((r) => r.to >= at - ROUNDING_MM);
    if (!run) throw new NoAnswer(`${name} has no path to cut`);
    const middle = add(run.start, times(run.along, at - run.from));
    const beyond: Pick<Force, "at" | "f">[] = entering.filter(({ atMm }) => (side === "tip" ? atMm > at + ROUNDING_MM : atMm > at - ROUNDING_MM));
    for (const { from, to, start, along } of runs) {
      const cutFrom = Math.max(from, at);
      if (to > cutFrom) beyond.push({ at: add(start, times(along, (cutFrom + to) / 2 - from)), f: times(perMm, to - cutFrom) });
    }
    let sum: V2 = [0, 0];
    let m = 0;
    for (const force of beyond) {
      sum = add(sum, force.f);
      m += cross(sub(force.at, middle), force.f);
    }
    return { n: dot(sum, run.along), v: cross(run.along, sum), m };
  };
  const combined = ({ n, v, m }: ReturnType<typeof across>, depth: number) => Math.hypot(n / section.area - (m * depth) / section.inertia, Math.sqrt(3) * v * section.shear(depth));

  const places = [boxFrom, boxTo, ...entering.map(({ atMm }) => atMm), ...runs.map(({ to }) => to)].filter((at) => at >= boxFrom && at <= boxTo);
  for (let at = boxFrom + ARM_SAMPLE_MM; at < boxTo; at += ARM_SAMPLE_MM) places.push(at);
  let peak = { mpa: -1, atMm: boxFrom, side: "tip" as ArmSide, depth: 0 };
  for (const atMm of places) {
    for (const side of ["foot", "tip"] as const) {
      const cut = across(atMm, side);
      for (const depth of section.depths) {
        const mpa = combined(cut, depth);
        if (mpa > peak.mpa + 1e-9) peak = { mpa, atMm, side, depth };
      }
    }
  }
  return {
    name,
    peak: qty("stress", peak.mpa, "MPa"),
    peakAtMm: peak.atMm,
    peakSide: peak.side,
    peakDepthMm: peak.depth,
    enters: entering.map(({ name: what, atMm }) => ({ name: what, atMm })),
    cut(atMm, side) {
      const { n, v, m } = across(atMm, side);
      return { n: qty("force", n, "N"), v: qty("force", v, "N"), m: qty("moment", m / 1000, "N.m") };
    },
    stress: (atMm, depthMm, side) => qty("stress", combined(across(clamp(atMm, boxFrom, boxTo), side), clamp(depthMm, -box.depthMm / 2, box.depthMm / 2)), "MPa"),
  };
}

function oilOf({ count = 1, boreMm, rodMm }: ArmRam, push: number): Pick<ArmRamAnswer, "oil"> {
  if (boreMm === undefined || rodMm === undefined) return {};
  const area = (count * Math.PI * (boreMm ** 2 - (push < 0 ? rodMm ** 2 : 0))) / 4;
  return { oil: qty("pressure", Math.abs(push) / area, "MPa") };
}

function solve(spec: ArmSpec, bodies: readonly ArmBody[]): ArmAnswer {
  const [problem] = armProblems(spec);
  if (problem) throw new NoAnswer(problem.message);
  const house = bodies.find(({ id }) => id === spec.house);
  if (!house) throw new NoAnswer(`The part has no body called ${spec.house}`);
  const { shared, weight } = sideView(house.transform, bodies);
  const bodiesOf = (i: number): readonly string[] => spec.links[i]?.bodies ?? [spec.house];

  const rams: ArmRamAnswer[] = [];
  const links: ArmLinkAnswer[] = [];
  const last = spec.links.length - 1;
  /** What the links beyond, or the load, put on the link being worked out. */
  let handed: readonly Force[] = [{ name: "Load", at: shared([...bodiesOf(last), spec.load.body], spec.load.at, "The load's hook"), f: weight(spec.load.massKg) }];
  for (let i = last; i >= 0; i--) {
    const link = spec.links[i];
    if (!link) continue;
    const { name, ram, box, massKg, centre } = link;
    const place = (point: ArmPoint) => shared(link.bodies, point, name);
    const pin = shared([...bodiesOf(i - 1), ...link.bodies], link.pin, `${name}'s pin`);
    const base = shared(bodiesOf(i - 1), ram.base, `${ram.name}'s lower eye`);
    const eye = place(ram.eye);
    const runs = runsOf((link.path ?? []).map(place));

    const perMm = box && massKg === undefined ? weight(sectionOf(box).area * STEEL_KG_PER_MM3) : ([0, 0] as const);
    const loads: Force[] = massKg !== undefined && centre ? [...handed, { name: `${name}'s weight`, at: place(centre), f: weight(massKg) }] : [...handed];
    const spread = runs.map(({ from, to, start, along }): Force => ({ name, at: add(start, times(along, (to - from) / 2)), f: times(perMm, to - from) }));

    const way = sub(eye, base);
    const reach = Math.hypot(...way);
    const along = times(way, 1 / Math.max(reach, 1));
    const lever = cross(sub(eye, pin), along);
    if (Math.abs(lever) < MIN_RAM_LEVER_MM) throw new NoAnswer(`${ram.name} can't hold the arm here: the ram's line passes too close to ${name}'s pin`);
    const outside = [...loads, ...spread];
    const push = -outside.reduce((sum, { at, f }) => sum + cross(sub(at, pin), f), 0) / lever;
    const held = times(along, push);
    const left = add(total(outside), held);

    rams.unshift({ name: ram.name, push: qty("force", push, "N"), ...oilOf(ram, push) });
    if (box) links.unshift(readBeam({ name, box, runs, perMm, forces: [...loads, { name: ram.name, at: eye, f: held }, { name: `${name} pin`, at: pin, f: times(left, -1) }] }));
    handed = [{ name: `${name} pin`, at: pin, f: left }, { name: ram.name, at: base, f: times(held, -1) }];
  }
  return { rams, links };
}

/** The arm's forces and stresses with the part's bodies where they are now (`partPoser`), or why there is no answer. */
export function solveArm(spec: ArmSpec, bodies: readonly ArmBody[]): ArmAnswer | { noAnswer: string } {
  try {
    return solve(spec, bodies);
  } catch (err) {
    if (err instanceof NoAnswer) return { noAnswer: err.message };
    throw err;
  }
}

/**
 * The arm's bodies with each link turned `turnsDeg` from the link before it,
 * measured from the way it is drawn, y toward z. The load hangs plumb. For a
 * sum without a placed part; a placed part's own bodies come from its joints.
 */
export function armBodies(spec: ArmSpec, turnsDeg: readonly number[]): ArmBody[] {
  const bodies: ArmBody[] = [];
  const put = (id: string, deg: number, from: ArmPoint, onto: V2) => {
    const c = Math.cos((deg * Math.PI) / 180);
    const s = Math.sin((deg * Math.PI) / 180);
    const place = ([y, z]: ArmPoint): V2 => [onto[0] + c * (y - from[0]) - s * (z - from[1]), onto[1] + s * (y - from[0]) + c * (z - from[1])];
    const [y, z] = place([0, 0]);
    bodies.push({ id, transform: [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, y, z, 1] });
    return place;
  };
  let place = put(spec.house, 0, [0, 0], [0, 0]);
  let deg = 0;
  spec.links.forEach((link, i) => {
    deg += turnsDeg[i] ?? 0;
    const pin = place(link.pin);
    for (const body of link.bodies) place = put(body, deg, link.pin, pin);
  });
  put(spec.load.body, 0, spec.load.at, place(spec.load.at));
  return bodies;
}
