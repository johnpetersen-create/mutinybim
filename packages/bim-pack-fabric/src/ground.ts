/**
 * From the corners of a cable net to the ground: pinned masts, stays that can
 * only pull, and one force for each footing or ground anchor.
 *
 * Every force comes from one solve of one named load case, so forces from
 * different cases can't be mixed. Statics only: no mast buckling, no weight of
 * the masts or stays, no stretch and no code factors.
 */
import { solveCableNet, type CableNetInput, type CableNetSolution, type Vec3 } from "./solver";

/** A mast pinned at both ends, holding one corner of the net up, with one or two stays back to the ground. */
export interface MastInput {
  readonly id: string;
  /** The net's anchor at the top of the mast. */
  readonly corner: string;
  /** Where the mast stands, in metres. The corner less this is the mast's height. */
  readonly base_m: Vec3;
  /** Where each stay meets the ground, in metres. */
  readonly stays_m: readonly Vec3[];
}

export interface SailToGroundInput {
  /** What the net is carrying ("Pre-tension only"). Printed with every force. */
  readonly load_case: string;
  readonly net: CableNetInput;
  readonly masts: readonly MastInput[];
  /** Corners something else holds (a wall, a frame). Their pull is handed on as it is. */
  readonly held_corners?: readonly string[];
}

export interface StayResult {
  readonly ground_m: Vec3;
  readonly length_m: number;
  readonly tension_kN: number;
  /** The force the stay puts ON its ground anchor. */
  readonly force_on_ground_kN: Vec3;
}

export interface MastResult {
  readonly id: string;
  readonly corner: string;
  readonly top_m: Vec3;
  readonly base_m: Vec3;
  readonly length_m: number;
  /** Positive squeezes the mast; negative would lift it off its foot. */
  readonly compression_kN: number;
  /** The force the mast puts ON its foot. Pinned, so there is no moment with it. */
  readonly force_on_foot_kN: Vec3;
  readonly stays: readonly StayResult[];
}

/** One place the structure pulls or pushes on something else. */
export interface GroundForce {
  /** Made from the kind and the mast's or corner's own name, so no two places share one: `foot/M1`, `stay/M1/2`, `held/A2`. */
  readonly id: string;
  /** What a person reads ("M1 foot"). */
  readonly label: string;
  /** The case this force came from, and its mark. */
  readonly load_case: string;
  readonly case_mark: string;
  readonly kind: "mast_foot" | "stay" | "held";
  readonly at_m: Vec3;
  /** The force the structure puts ON the ground (or on whatever holds the corner). Reverse all three for the reaction. */
  readonly force_kN: Vec3;
}

export interface SailToGround {
  readonly load_case: string;
  /** Eight characters worked out from the whole input, so two cases with one name still read apart. */
  readonly case_mark: string;
  readonly net: CableNetSolution;
  readonly masts: readonly MastResult[];
  readonly ground: readonly GroundForce[];
  /** Everything on the ground less everything put on the net, in force and in moment about the middle of the corners. */
  readonly maxForceError_kN: number;
  readonly maxMomentError_kNm: number;
  readonly balanced: boolean;
}

export type SailToGroundResult = { readonly ok: true; readonly ground: SailToGround } | { readonly ok: false; readonly reason: string };

/** Parts of the largest force (or force times span) that still count as nothing. */
const TOLERANCE = 1e-6;
/** Directions closer than this can't share a pull between them. */
const SINGULAR = 1e-6;

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (a: Vec3, k: number): Vec3 => [a[0] * k || 0, a[1] * k || 0, a[2] * k || 0];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (a: Vec3): number => Math.hypot(...a);
const largest = (a: Vec3): number => Math.max(...a.map(Math.abs));

const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));

/** The same whatever order an object's keys were written in. */
const inOrder = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(inOrder) : v && typeof v === "object" ? Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, inOrder(x)]) : v;

/** FNV-1a over the input. It tells cases apart for a reader; it is not a security check. */
function markOf(input: SailToGroundInput, load_case: string): string {
  const { net, masts, held_corners } = input;
  const text = JSON.stringify(inOrder({ load_case, anchors: net.anchors_m, branches: net.branches, loads: net.loads_kN ?? {}, masts, held: held_corners ?? [] }));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

/** A name inside a ground id, with the id's own separator written out. */
const inId = (name: string): string => name.replace(/[%/]/g, (c) => (c === "%" ? "%25" : "%2F"));

/**
 * One mast: splits the net's pull on its top between the mast and its stays.
 * Refuses when they can't hold it without a stay pushing or the foot being fixed.
 */
export function carryMast(
  id: string,
  pull_kN: Vec3,
  top_m: Vec3,
  base_m: Vec3,
  stays_m: readonly Vec3[],
): { readonly ok: true; readonly mast: Omit<MastResult, "corner"> } | { readonly ok: false; readonly reason: string } {
  const no = (why: string) => ({ ok: false as const, reason: `Mast ${id}: ${why}` });
  if (!isPoint(base_m)) return no("give the position of its foot (base_m). Without it the mast has no height, and nothing can be handed to a footing.");
  if (!(top_m[2] - base_m[2] > 1e-6)) return no("it has no height: its foot must be below the corner it holds up.");
  if (stays_m.length < 1 || stays_m.length > 2) return no("give it one or two stays. A mast pinned at its foot falls over without one, and three or more can't be shared by statics alone.");
  const down = minus(base_m, top_m);
  const length_m = size(down);
  const mastDown = times(down, 1 / length_m);
  const stays: { readonly ground_m: Vec3; readonly length_m: number; readonly dir: Vec3 }[] = [];
  for (const [i, ground_m] of stays_m.entries()) {
    if (!isPoint(ground_m)) return no(`stay ${i + 1} needs a position [x, y, z] in metres.`);
    const along = minus(ground_m, top_m);
    const long = size(along);
    if (!(long > 1e-6)) return no(`stay ${i + 1} has no length: it ends at the top of the mast.`);
    stays.push({ ground_m, length_m: long, dir: times(along, 1 / long) });
  }

  // At the top: pull + (each tension along its stay) - (compression along the mast) = 0.
  const [first, second] = stays;
  if (!first) return no("give it a stay.");
  const small = size(pull_kN) * TOLERANCE;
  let tensions: number[];
  let compression_kN: number;
  if (second) {
    const det = dot(cross(first.dir, second.dir), mastDown);
    if (Math.abs(det) < SINGULAR) return no("both stays are in one plane with the mast, so nothing holds it the other way. Spread them.");
    tensions = [-dot(cross(pull_kN, second.dir), mastDown) / det, -dot(cross(first.dir, pull_kN), mastDown) / det];
    compression_kN = dot(cross(first.dir, second.dir), pull_kN) / det;
  } else {
    const normal = cross(first.dir, mastDown);
    const n2 = dot(normal, normal);
    if (Math.sqrt(n2) < SINGULAR) return no("its stay is in line with it, so nothing holds it sideways.");
    const left = Math.abs(dot(pull_kN, normal)) / Math.sqrt(n2);
    if (left > small) return no(`one stay only holds a pull in its own plane, and ${left.toFixed(3)} kN is left over sideways. Turn it in line with the pull, or add a second stay.`);
    tensions = [-dot(cross(pull_kN, mastDown), normal) / n2];
    compression_kN = dot(cross(first.dir, pull_kN), normal) / n2;
  }
  const pushing = tensions.findIndex((t) => t < -small);
  if (pushing >= 0) return no(`stay ${pushing + 1} would have to push with ${Math.abs(tensions[pushing] ?? 0).toFixed(3)} kN, and a stay can only pull. Move it to the other side of the mast from the pull.`);
  return {
    ok: true,
    mast: {
      id,
      top_m,
      base_m,
      length_m,
      compression_kN,
      force_on_foot_kN: times(mastDown, compression_kN),
      stays: stays.map((s, i) => {
        const tension_kN = Math.max(0, tensions[i] ?? 0);
        return { ground_m: s.ground_m, length_m: s.length_m, tension_kN, force_on_ground_kN: times(s.dir, -tension_kN) };
      }),
    },
  };
}

/** A whole net, down to the ground, for one load case. Refuses rather than leave a corner out. */
export function sailToGround(input: SailToGroundInput): SailToGroundResult {
  const no = (reason: string): SailToGroundResult => ({ ok: false, reason });
  if (!input || typeof input !== "object") return no("Give a sail: its load case, net and masts.");
  const load_case = typeof input.load_case === "string" ? input.load_case.trim() : "";
  if (!load_case) return no("Name the load case. Every force on the ground belongs to one.");
  // Checked as `unknown`: narrowing the list itself would turn every mast into `any`.
  const listed: unknown = input.masts;
  if (!Array.isArray(listed)) return no("Give the masts as a list.");
  const solved = solveCableNet(input.net);
  if (!solved.ok) return no(solved.reason);
  const net = solved.solution;

  const case_mark = markOf(input, load_case);

  const heldBy = new Map<string, string>();
  const claim = (corner: string, by: string): string | null => {
    if (!Object.hasOwn(net.anchors_m, corner)) return `${by} holds corner ${corner}, which isn't an anchor of the net.`;
    if (net.unusedAnchors.includes(corner)) return `${by} holds corner ${corner}, which no cable reaches.`;
    if (heldBy.has(corner)) return `Corner ${corner} is held twice, by ${heldBy.get(corner)} and ${by}.`;
    heldBy.set(corner, by);
    return null;
  };

  const masts: MastResult[] = [];
  const ground: GroundForce[] = [];
  const names = new Set<string>();
  for (const m of input.masts) {
    const id = typeof m?.id === "string" ? m.id.trim() : "";
    if (!id) return no("Give every mast an id.");
    if (names.has(id)) return no(`Two masts are called ${id}, or one is listed twice.`);
    names.add(id);
    const problem = claim(m.corner, `mast ${id}`);
    if (problem) return no(problem);
    const top = net.anchors_m[m.corner];
    const pull = net.pull_on_anchor_kN[m.corner];
    if (!top || !pull) return no(`The net gave no pull at corner ${m.corner}.`);
    const carried = carryMast(id, pull, top, m.base_m, Array.isArray(m.stays_m) ? m.stays_m : []);
    if (!carried.ok) return no(carried.reason);
    const mast = { ...carried.mast, corner: m.corner };
    masts.push(mast);
    ground.push({ id: `foot/${inId(id)}`, label: `${id} foot`, load_case, case_mark, kind: "mast_foot", at_m: mast.base_m, force_kN: mast.force_on_foot_kN });
    mast.stays.forEach((s, i) => ground.push({ id: `stay/${inId(id)}/${i + 1}`, label: `${id} stay ${i + 1}`, load_case, case_mark, kind: "stay", at_m: s.ground_m, force_kN: s.force_on_ground_kN }));
  }
  for (const corner of input.held_corners ?? []) {
    const problem = claim(corner, "something else");
    if (problem) return no(problem);
    ground.push({ id: `held/${inId(corner)}`, label: `Corner ${corner}`, load_case, case_mark, kind: "held", at_m: net.anchors_m[corner] ?? [0, 0, 0], force_kN: net.pull_on_anchor_kN[corner] ?? [0, 0, 0] });
  }
  const loose = Object.keys(net.anchors_m).filter((id) => !heldBy.has(id) && !net.unusedAnchors.includes(id));
  if (loose.length) return no(`Nothing holds corner ${loose.join(", ")}. Give it a mast, or list it in held_corners if something else holds it.`);

  // A corner may be called "M1 foot". Say what each one is when two read the same.
  const seen = new Map<string, number>();
  for (const g of ground) seen.set(g.label, (seen.get(g.label) ?? 0) + 1);
  const places = ground.map((g): GroundForce => ((seen.get(g.label) ?? 0) > 1 ? { ...g, label: `${g.label} (${{ mast_foot: "mast foot", stay: "stay anchor", held: "held corner" }[g.kind]})` } : g));
  if (new Set(ground.map((g) => g.id)).size !== ground.length) return no("Two places on the ground came out with the same id. Rename a mast or a corner.");

  // Check the whole thing from outside, without using how it was split.
  const corners = [...heldBy.keys()].map((id): Vec3 => net.anchors_m[id] ?? [0, 0, 0]);
  const middle = times(corners.reduce<Vec3>(plus, [0, 0, 0]), 1 / corners.length);
  let force: Vec3 = [0, 0, 0];
  let moment: Vec3 = [0, 0, 0];
  let most = 0;
  let reach = 0;
  const add = (at: Vec3, f: Vec3, sign: 1 | -1) => {
    const arm = minus(at, middle);
    force = plus(force, times(f, sign));
    moment = plus(moment, times(cross(arm, f), sign));
    most = Math.max(most, size(f));
    reach = Math.max(reach, size(arm));
  };
  for (const g of ground) add(g.at_m, g.force_kN, 1);
  for (const [node, f] of Object.entries(input.net.loads_kN ?? {})) add(net.nodes_m[node] ?? [0, 0, 0], f, -1);
  const maxForceError_kN = largest(force);
  const maxMomentError_kNm = largest(moment);
  if (!Number.isFinite(maxForceError_kN) || !Number.isFinite(maxMomentError_kNm)) return no("These sizes or forces are beyond what a number can hold.");
  const balanced = maxForceError_kN <= most * TOLERANCE && maxMomentError_kNm <= most * reach * TOLERANCE;
  if (!balanced) return no(`The forces on the ground don't balance the sail: ${maxForceError_kN.toExponential(2)} kN and ${maxMomentError_kNm.toExponential(2)} kN·m are left over.`);
  return { ok: true, ground: { load_case, case_mark, net, masts, ground: places, maxForceError_kN, maxMomentError_kNm, balanced } };
}

/** One reaction set in kN, as `struct.pad_footing_assembly` takes it with `units: "si"`. */
export interface FootingReaction {
  readonly id: string;
  readonly label: string;
  readonly level: "service" | "strength";
  readonly compression: number;
  readonly uplift: number;
  readonly vx: number;
  readonly vy: number;
}

/**
 * A force on the ground as a footing calc reads it. You say whether the load
 * case was a service or a strength one: nothing here applies a load factor.
 * The id carries the case's mark, so one foot can hand over several cases.
 */
export function footingReaction(g: GroundForce, level: "service" | "strength"): FootingReaction {
  const [vx, vy, fz] = g.force_kN;
  return { id: `${g.id}@${g.case_mark}`, label: `${g.label}, ${g.load_case}`.slice(0, 160), level, compression: Math.max(0, -fz), uplift: Math.max(0, fz), vx, vy };
}
