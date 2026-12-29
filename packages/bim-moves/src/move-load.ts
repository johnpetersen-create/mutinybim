import {
  applyMat4, IDENTITY_MAT4, liftRefusal, LOAD_LEVEL_DEG, mat4Of, forkLoadOf, mountPoint, mulMat4, partBaseMm, partPoser, partToWorld,
  type DrivePose, type LiftRefusal, type LoadPlace, type ModelState, type PartDrive, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, growAabb, p3, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { depthOf, goesDeeper, lowest as lowestAlong } from "./goes-deeper";
import { moveHeldPieces } from "./move-held-part";
import { slideContactInterval } from "./slide-contact";
import type { bodyReader } from "./moves";
import { poseContact } from "./turn-contact";

type Values = PartInstance["values"];
type Mat4Tuple = LoadPlace["at"];

/** What stands where, while a truck's forks are worked. Loads forks have moved are not where the model has them. */
export interface ForkScene {
  /** Where the truck stands, from where it was placed. */
  readonly pose: DrivePose;
  readonly upMm: number;
  /** The truck's values this much of the way through the move its driver asks for. */
  valuesAt(share: number): Values;
  readonly nearIds: Iterable<string>;
  readonly loads: ReadonlyMap<string, LoadPlace>;
}
/** Empty forks that came up under a load. They can go `share` of the way. */
export interface ForksUnder {
  readonly loadId: string;
  readonly share: number;
  /** Where it sits on them from then on. Null when they don't lift it. */
  readonly place: LoadPlace | null;
  readonly refused: LiftRefusal | null;
  /** What stands on it, when it is `covered`. */
  readonly coveredBy: string | null;
}
/** A load on the forks, `share` of the way through a move of theirs. */
export interface LoadShift {
  readonly share: number;
  /** What stopped it there. Null when nothing that can be read exactly did. */
  readonly obstacleId: string | null;
  /** It was on its way down. */
  readonly down: boolean;
  /** Where it would stand if it were set down there, level. Null while it leans too far for that. */
  readonly standing: LoadPlace | null;
  /** What it would go into as it stands up there. Null when nothing that can be read exactly is in its way. */
  readonly blockedBy: string | null;
}
/** What a truck's forks do with loads. Asked only while its driver works them. */
export interface DriveForks {
  /** Whether this load can be read exactly. One that can't may be anywhere, so it is never lifted, and `under` may not find it. */
  reads(loadId: string): boolean;
  under(scene: ForkScene): ForksUnder | null;
  shift(scene: ForkScene, loadId: string): LoadShift | null;
  /** Whether `under` answers for these forks and this load all through the move: they go up, and are not deep in it already. */
  vouches(scene: ForkScene, loadId: string): boolean;
}

/** Deeper than this counts as in it. Two faces that only touch are a load on its forks, or on the floor. */
const IN_MM = 1e-6;
/** In something by more than this already: it was put there, so it may be taken out. */
const INSIDE_MM = 1;
/** A load stood upright on forks that lean has their tips no further than this up into it: a degree, along a long fork. */
const LEANT_MM = 30;
/** The nominal distance between sampled poses. A thinner solid can fit between looks. */
const LOOK_MM = 2;
const MAX_LOOKS = 512;
/** How near to the contact the search ends. */
const NEAR_MM = 1e-4;
/** A load is raised this far to feel for what stands on it. */
const FEEL_MM = 1;
const RAD = Math.PI / 180;

export interface Solid { readonly solid: Convex; readonly box: Aabb }
export const boxed = (solid: Convex): Solid => ({ solid, box: aabbOfPoints(solid.points) });

/** The inverse of a matrix that only turns and moves. */
export function unmove(m: Mat4Tuple): Mat4Tuple {
  const back = (r: number) => -((m[4 * r] ?? 0) * m[12] + (m[4 * r + 1] ?? 0) * m[13] + (m[4 * r + 2] ?? 0) * m[14]);
  return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, back(0), back(1), back(2), 1];
}

/** A solid turned and moved. */
export function moved(c: Convex, m: Mat4Tuple): Convex {
  const point = ({ x, y, z }: P3) => p3(...applyMat4(m, [x, y, z]));
  const way = ({ x, y, z }: P3) => p3(m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z);
  return { points: c.points.map(point), normals: c.normals.map(way), edges: c.edges.map(way) };
}

/** Turned about the vertical, then moved. */
function turned(deg: number, [x, y, z]: readonly [number, number, number]): Mat4Tuple {
  const [c, s] = [Math.cos(deg * RAD), Math.sin(deg * RAD)];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

/** A placed part's own frame as drawn to the building. */
export function placeOf(model: ModelState, part: PartInstance): Mat4Tuple {
  const base = partBaseMm(model, part);
  const way = (axis: readonly [number, number, number]) => {
    const [x, y, z] = mountPoint(part.mount, axis);
    const at = partToWorld({ position: { x: 0, y: 0 }, rotationDeg: part.rotationDeg }, { x, y });
    return [at.x, at.y, z] as const;
  };
  const [x, y, z] = [way([1, 0, 0]), way([0, 1, 0]), way([0, 0, 1])];
  return [...x, 0, ...y, 0, ...z, 0, part.position.x, part.position.y, base, 1];
}

/** How far something leans from upright, degrees. */
const leanDeg = (m: Mat4Tuple) => Math.atan2(Math.hypot(m[8], m[9]), m[10]) / RAD;

const lowest = (solids: readonly Solid[]) => Math.min(...solids.map(({ box }) => box.min.z));

/** Set upright where it stands, facing the way it does, with its lowest point as high as it was. */
function stoodUp(at: Mat4Tuple, own: readonly Solid[]): Mat4Tuple {
  if (at[8] === 0 && at[9] === 0) return at;
  const middle: readonly [number, number, number] = (({ min, max }) => [(min.x + max.x) / 2, (min.y + max.y) / 2, min.z] as const)(aabbOfPoints(own.flatMap(({ solid }) => solid.points)));
  const upright = turned(Math.atan2(at[1], at[0]) / RAD, [0, 0, 0]);
  const [was, now] = [applyMat4(at, [...middle]), applyMat4(upright, [...middle])];
  const low = Math.min(...own.flatMap(({ solid }) => solid.points.map(({ x, y, z }) => applyMat4(at, [x, y, z])[2])));
  return mat4Of([...upright.slice(0, 12), was[0] - now[0], was[1] - now[1], low - now[2], 1]);
}

/** What a load would go into, by more than the hair it may already be in it, as it is stood up from `leaning` to `upright`. */
function standsIn(own: readonly Solid[], leaning: Mat4Tuple, upright: Mat4Tuple, near: Iterable<readonly [string, readonly Solid[]]>): string | null {
  const all = own.map(({ solid }) => ({ was: moved(solid, leaning), now: boxed(moved(solid, upright)) }));
  for (const [id, solids] of near) for (const other of solids) for (const { was, now } of all) {
    if (!aabbOverlap(now.box, other.box)) continue;
    const deep = poseContact(now.solid, other.solid).overlapMm;
    if (deep > INSIDE_MM && deep > poseContact(was, other.solid).overlapMm + INSIDE_MM) return id;
  }
  return null;
}

/** How far the corners of a solid bow from their chords on a smooth way, along a direction, from its poses at the start, half way and the end. Twice what they show leaves room for a bow that changes. */
function bowOf([from, half, to]: readonly (Convex | null)[]): (along: P3) => number {
  const bows = (half?.points ?? []).map((q, i) => { const p = from?.points[i] ?? q, r = to?.points[i] ?? q; return p3(2 * q.x - p.x - r.x, 2 * q.y - p.y - r.y, 2 * q.z - p.z - r.z); });
  return (n) => { let most = 0; for (const { x, y, z } of bows) most = Math.max(most, Math.abs(x * n.x + y * n.y + z * n.z)); return most; };
}

/** Asked once for each share. */
function once<T>(ask: (share: number) => T): (share: number) => T {
  const known = new Map<number, T>();
  return (share) => { let now = known.get(share); if (now === undefined) known.set(share, now = ask(share)); return now; };
}

/** How far along a move the first of `moving` goes into something near, and what. `carries` takes them from where they are now. */
export function firstInto(moving: readonly Solid[], near: Iterable<readonly [string, readonly Solid[]]> | ((swept: Aabb) => Iterable<readonly [string, readonly Solid[]]>), carries: (share: number) => Mat4Tuple | null): { readonly share: number; readonly id: string } | null {
  const at = once(carries), end = at(1);
  if (!end) return { share: 0, id: "" };
  const all = moving.map(({ solid, box }) => {
    const last = moved(solid, end);
    const goes = Math.max(...solid.points.map((p, i) => { const q = last.points[i] ?? p; return Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z); }));
    const poseAt = once((share) => { const by = at(share); return by && moved(solid, by); });
    const bow = once(() => bowOf([0, 0.5, 1].map(poseAt)));
    return { solid, goes, poseAt, bowMm: (along: P3) => bow(0)(along), swept: growAabb(aabbOfPoints([box.min, box.max, ...last.points]), goes + LOOK_MM) };
  });
  let looks = Math.min(MAX_LOOKS, Math.max(1, Math.ceil(Math.max(...all.map((m) => m.goes)) / LOOK_MM)));
  // For a translation, SAT gives an interval even when the solids are thinner than the look spacing.
  // Endpoints alone need not describe an articulated path; treat that midpoint only as an extra
  // candidate pose, and always test it against the actual motion (not the endpoint chord).
  const stroke = Math.hypot(end[12], end[13], end[14]);
  const direction = stroke > 0 && end.slice(0, 12).every((n, i) => Math.abs(n - (IDENTITY_MAT4[i] ?? 0)) < 1e-10)
    ? p3(end[12] / stroke, end[13] / stroke, end[14] / stroke) : null;
  // A joint can travel along a straight line at a changing speed. Find its control
  // share at the midpoint distance, then let goesIn check the actual solids there.
  const shareAt = (distance: number, axis: P3) => {
    let lo = 0, hi = 1, t = distance / stroke;
    for (let i = 0; i < 40; i++) {
      const by = at(t);
      if (!by) break;
      const movedMm = by[12] * axis.x + by[13] * axis.y + by[14] * axis.z;
      if (Math.abs(movedMm - distance) <= IN_MM) break;
      if (movedMm < distance) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };
  // Check for detours before culling obstacles. Reuse the regular looks and
  // probe short or closed strokes too. A formula entirely between probes can
  // still escape detection. For a turn, allow for the ordinary bow of each
  // rotating basis vector (of order angle squared) away from its chord.
  const samples = Math.max(6, looks);
  const turn = !direction && stroke > 0;
  const slack = turn ? Math.max(1e-9, (3 - end[0] - end[5] - end[10]) / 4) : 1e-9;
  let swings = false;
  for (let i = 1; i < samples && !swings; i++) {
    const t = i / samples, m = at(t);
    if (!m) return { share: 0, id: "" };
    for (let k = 0; k < (turn ? 11 : 15); k++) {
      const start = IDENTITY_MAT4[k] ?? 0;
      if (Math.abs((m[k] ?? 0) - start - ((end[k] ?? 0) - start) * t) > slack) { swings = true; break; }
    }
    // A turning mast can also translate independently (e.g. a formula-driven
    // lift). The rotation entries alone cannot see that. Test the world
    // corners, not the matrix's translation about an arbitrary world origin.
    // A simple arc up to half a circle bows no more than half its chord.
    if (turn && !swings) swings = all.some(({ solid, goes }) => solid.points.some(({ x, y, z }) => {
      const point = [x, y, z] as const;
      const q = applyMat4(m, point), r = applyMat4(end, point);
      return Math.hypot(q[0] - x - t * (r[0] - x), q[1] - y - t * (r[1] - y), q[2] - z - t * (r[2] - z)) > goes / 2 + IN_MM;
    }));
  }
  // Estimate travel per unit share from the fastest corner, including lateral
  // motion. Use it for both the search box and the gaps between regular looks.
  if (swings) for (const piece of all) {
    let previous = piece.solid;
    for (let i = 1; i <= samples; i++) {
      const next = piece.poseAt(i / samples);
      if (!next) return { share: 0, id: "" };
      for (const [j, p] of previous.points.entries()) {
        const q = next.points[j] ?? p;
        piece.goes = Math.max(piece.goes, samples * Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z));
      }
      previous = next;
    }
    piece.swept = growAabb(piece.swept, piece.goes);
  }
  // The preliminary detour probes were used to estimate travel; retain
  // them as contact looks as well. In particular an observed excursion at
  // 1/6 of a closed stroke need not coincide with a dyadic midpoint.
  if (swings) looks = samples;
  let first: { share: number; id: string } | null = null;
  // The caller can use the very same search envelope as the narrow phase,
  // including detour probes. An endpoint-only spatial query can omit a hit.
  const targets = typeof near === "function"
    ? near(aabbOfPoints(all.flatMap(({ swept }) => [swept.min, swept.max]))) : near;
  for (const [id, solids] of targets) for (const other of solids) for (const { solid, goes, swept, poseAt, bowMm } of all) {
    if (goes === 0 || !aabbOverlap(other.box, swept)) continue;
    const depth = (share: number) => { const by = poseAt(share); return by ? poseContact(by, other.solid).overlapMm : Infinity; };
    const { mm, out, overlapMm: parked } = depthOf(solid, other.solid);
    if (parked > INSIDE_MM) continue;
    const penetrates = (n: number) => n > IN_MM && n > parked + IN_MM;
    const goesIn = (share: number) => penetrates(depth(share));
    const interval = direction && slideContactInterval(solid, other.solid, direction, stroke);
    let extra = interval && direction ? shareAt((interval[0] + interval[1]) / 2, direction) : null;
    // A tilt can go into something and out again between two looks. Look closer wherever the gaps at both ends
    // are small enough for a smooth turn to have crossed them. An arc up to half a circle is under twice its chord.
    // The search is bounded, so it finds more stops but proves nothing clear.
    let budget = 0;
    const between = (lo: number, hi: number, left: number, right: number): number | null => {
      const reach = 2 * goes * (hi - lo);
      if (reach < NEAR_MM || left + right < -reach || budget <= 0) return null;
      budget--;
      const mid = (lo + hi) / 2, d = depth(mid);
      if (penetrates(d)) return mid;
      return between(lo, mid, left, d) ?? between(mid, hi, d, right);
    };
    let clear = 0, prior = parked;
    // No look, no closer one and nothing between them finds it when it stays off along one direction by what it goes in half a look.
    const ends = lowestAlong(solid, out) + mm;
    /** Whether it stays more than this off along that direction at so many even looks. */
    const stays = (offMm: number, n: number) => { for (let i = 0; i <= n; i++) { const by = poseAt(i / n); if (!by || lowestAlong(by, out) - ends <= offMm) return false; } return true; };
    if (extra === null && -mm > goes / looks && stays(goes / looks, looks)) continue;
    for (let i = 1; i <= looks && clear < (first?.share ?? Infinity); i++) {
      let share = i / looks;
      if (extra !== null && extra > clear && extra < share) {
        share = extra;
        extra = null;
        i--; // Keep the regular look as well.
      }
      const now = depth(share);
      if (!penetrates(now)) {
        budget = swings ? 256 : 96;
        const hit = (swings || !direction) && Math.min(prior, now) < -IN_MM ? between(clear, share, prior, now) : null;
        if (hit === null) { clear = share; prior = now; continue; }
        share = hit;
      }
      let into = share;
      while ((into - clear) * goes > NEAR_MM) { const half = (clear + into) / 2; if (goesIn(half)) into = half; else clear = half; }
      if (clear < (first?.share ?? Infinity)) first = { share: clear, id };
      break;
    }
    // Looks can fall on both sides of something met slowly, and the closer ones run out. A smooth way is bounded between them too.
    const limit = Math.max(0, mm) + IN_MM;
    const met = mm > INSIDE_MM || stays(bowMm(out) / 4 - limit, 2) ? null : goesDeeper({ poseAt: (share) => poseAt(share) ?? other.solid, goesMm: goes, bowMm }, other.solid, limit, 0, NEAR_MM);
    if (met && met[0] < (first?.share ?? Infinity)) first = { share: met[0], id };
  }
  return first;
}

export interface OwnLoad {
  /** Its solids in its own frame. Exact ones are the load itself; any others only bound it. */
  readonly solids: readonly Solid[];
  readonly exact: boolean;
  readonly massKg: number | undefined;
}

/** Reads each load of a model once, in its own frame. */
export function loadReader(model: ModelState, read: ReturnType<typeof bodyReader>): (id: string) => OwnLoad | null {
  const known = new Map<string, OwnLoad | null>();
  return (id) => {
    let own = known.get(id);
    if (own === undefined) {
      const part = model.elements[id], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      const load = type?.kind === "part_type" ? forkLoadOf(type.definition) : null;
      own = null;
      if (load && part?.kind === "part") {
        const held = type?.kind === "part_type" ? moveHeldPieces(model, part, type.definition) : null;
        const { exact, pieces } = held && !held.some(({ round }) => round) ? { exact: true, pieces: held.map(({ solid }) => solid) }
          : (({ grade, pieces }) => ({ exact: grade === "exact", pieces }))(read(part, true));
        const back = unmove(placeOf(model, part));
        own = { exact, massKg: load.massKg, solids: pieces.map((c) => boxed(moved(c, back))) };
      }
      known.set(id, own);
    }
    return own;
  };
}

/** The forks of a part to drive, as Moves reads them. Null when it has none, or they can't be read exactly. The rest of the part may be drawn in any way. */
export function openForks({ model, part, definition, drive, poseMat, solidsOf, loadIn }: {
  readonly model: ModelState; readonly part: PartInstance; readonly definition: PartTypeDefinition; readonly drive: PartDrive;
  /** Carries what stands where the truck was placed to where it is. */
  poseMat(pose: DrivePose, upMm: number): Mat4Tuple;
  /** What anything else in the model is made of, where it stands. */
  solidsOf(id: string): readonly Solid[];
  loadIn: ReturnType<typeof loadReader>;
}): (DriveForks & { readonly onForks: (values: Values, at: Mat4Tuple) => Mat4Tuple | null }) | null {
  const { forks } = drive;
  const pose = forks && partPoser(definition, "fine", part.values);
  const held = pose && definition.model ? moveHeldPieces(model, part, definition, new Set([forks.body])) : null;
  const now = pose?.(part.values)?.find(({ id }) => id === forks?.body);
  if (!pose || !forks || !held?.length || !now || held.some(({ round }) => round)) return null;
  const place = placeOf(model, part);
  /** The forks' own frame to where the truck was placed. */
  const forkAt = (values: Values) => { const body = pose({ ...part.values, ...values })?.find(({ id }) => id === forks.body); return body ? mulMat4(place, body.transform) : null; };
  const back = unmove(mulMat4(place, now.transform));
  const tines = held.map(({ solid }) => moved(solid, back));

  /** Everything solid near the truck, loads where forks left them. Those on other forks are left to the look around. */
  function* standing({ nearIds, loads }: ForkScene, but: string): Generator<readonly [string, readonly Solid[]]> {
    for (const id of new Set(nearIds)) if (id !== part.id && id !== but && !loads.has(id)) yield [id, solidsOf(id)];
    for (const [id, { on, at }] of loads) {
      const own = on === null && id !== but ? loadIn(id) : null;
      if (own?.exact) yield [id, own.solids.map(({ solid }) => boxed(moved(solid, at)))];
    }
  }

  /** Carries what the forks hold through the move, from where it is at its start. */
  const along = ({ pose: at, upMm, valuesAt }: ForkScene) => {
    const truck = poseMat(at, upMm), start = forkAt(valuesAt(0));
    if (!start) return null;
    const from = mulMat4(truck, start), undo = unmove(from);
    return { from, by: (share: number) => { const there = share === 0 ? start : forkAt(valuesAt(share)); return there ? (share === 0 ? IDENTITY_MAT4 : mulMat4(mulMat4(truck, there), undo)) : null; } };
  };

  const whereIs = ({ loads }: ForkScene, id: string) => { const p = model.elements[id]; return loads.get(id)?.at ?? (p?.kind === "part" ? placeOf(model, p) : null); };
  /** A load that is on no forks, where it stands. */
  const standingLoad = (scene: ForkScene, id: string) => {
    const load = id !== part.id && scene.loads.get(id)?.on == null ? loadIn(id) : null, at = load && whereIs(scene, id);
    return load && at ? { exact: load.exact, solids: load.solids.map(({ solid }) => boxed(moved(solid, at))) } : null;
  };
  /** Whether the forks are on their way up, this far through the move. */
  const rises = ([first]: readonly Solid[], by: (share: number) => Mat4Tuple | null, share: number) => {
    const [then, later] = share > 1 - 1e-3 ? [by(1 - 1e-3), by(1)] : [by(share), by(share + 1e-3)];
    if (!first || !then || !later) return false;
    const { min, max } = first.box, middle: [number, number, number] = [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2];
    return applyMat4(later, middle)[2] > applyMat4(then, middle)[2];
  };
  /** How a fork is in a load it was in before the move: up into its underside by a hair, as when the load was stood up on it, or deeper. */
  const inside = (tine: Solid, other: Solid): "leant" | "deep" | null => {
    if (!aabbOverlap(tine.box, other.box)) return null;
    const deep = poseContact(tine.solid, other.solid).overlapMm;
    if (deep <= INSIDE_MM) return null;
    const lower = moved(tine.solid, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -deep * 1.01 - NEAR_MM, 1]);
    return deep <= LEANT_MM && poseContact(lower, other.solid).overlapMm <= 0 ? "leant" : "deep";
  };

  return {
    onForks: (values, at) => { const there = forkAt(values); return there && mulMat4(there, at); },

    reads: (id) => loadIn(id)?.exact === true,

    vouches(scene, loadId) {
      const path = along(scene), own = path && tines.map((tine) => boxed(moved(tine, path.from)));
      const load = own && [...scene.nearIds, ...scene.loads.keys()].includes(loadId) ? standingLoad(scene, loadId) : null;
      return path !== null && own !== null && load?.exact === true && rises(own, path.by, 0) && !own.some((tine) => load.solids.some((other) => inside(tine, other) === "deep"));
    },

    under(scene) {
      const path = along(scene);
      if (!path) return null;
      const { from, by } = path;
      const own = tines.map((tine) => boxed(moved(tine, from)));
      const near = new Map<string, readonly Solid[]>();
      for (const id of new Set([...scene.nearIds, ...scene.loads.keys()])) {
        const load = standingLoad(scene, id);
        if (load) near.set(id, load.solids);
      }
      const already = [...near].find(([, solids]) => own.some((tine) => solids.some((other) => inside(tine, other) === "leant")));
      const met = already ? { share: 0, id: already[0] } : near.size > 0 ? firstInto(own, near, by) : null;
      const load = met && loadIn(met.id), at = met && whereIs(scene, met.id), then = met && by(met.share);
      if (!met || !load || !at || !then) return null;
      // It is lifted from below. Forks that come down on one, or swing into its side, only stop.
      if (!rises(own, by, met.share)) return null;

      const answer = (refused: LiftRefusal | null, coveredBy: string | null = null): ForksUnder => {
        const forksNow = mulMat4(then, from);
        return { loadId: met.id, share: met.share, refused, coveredBy, place: refused === null ? { on: part.id, at: mulMat4(unmove(forksNow), at) } : null };
      };
      if (!load.exact) return answer("unread");
      // Seen from the truck: x ahead, y to its left.
      const heading = (part.rotationDeg + scene.pose.headingDeg + headingOf(part, drive)) * RAD;
      const [ax, ay] = [Math.cos(heading), Math.sin(heading)];
      const spans = (points: readonly P3[]) => { const [u, v] = [points.map(({ x, y }) => x * ax + y * ay), points.map(({ x, y }) => y * ax - x * ay)]; return { ahead: [Math.min(...u), Math.max(...u)] as const, left: [Math.min(...v), Math.max(...v)] as const }; };
      const askew = (((Math.atan2(at[1], at[0]) - heading) / RAD) % 90 + 90) % 90;
      const forksNow = mulMat4(then, from);
      const refused = liftRefusal({
        forks: tines.map((tine) => { const { ahead, left } = spans(moved(tine, forksNow).points); return { tipMm: ahead[1], leftMm: (left[0] + left[1]) / 2 }; }),
        load: spans((near.get(met.id) ?? []).flatMap(({ solid }) => solid.points)),
        askewDeg: Math.min(askew, 90 - askew), tiltDeg: leanDeg(forksNow), massKg: load.massKg, capacityKg: forks.capacityKg,
      });
      if (refused) return answer(refused);
      const covered = firstInto(near.get(met.id) ?? [], standing(scene, met.id), (share) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, FEEL_MM * share, 1]);
      return covered ? answer("covered", covered.id) : answer(null);
    },

    shift(scene, loadId) {
      const path = along(scene), load = loadIn(loadId), place = scene.loads.get(loadId);
      if (!path || !load?.exact || place?.on !== part.id) return null;
      const at = mulMat4(path.from, place.at);
      const met = firstInto(load.solids.map(({ solid }) => boxed(moved(solid, at))), standing(scene, loadId), path.by);
      const share = met?.share ?? 1;
      const [then, end] = [path.by(share), path.by(1)];
      if (!then || !end) return { share: 0, obstacleId: null, down: false, standing: null, blockedBy: null };
      const there = mulMat4(then, at);
      const lowestAt = (m: Mat4Tuple) => lowest(load.solids.map(({ solid }) => boxed(moved(solid, m))));
      const standingAt = leanDeg(there) <= LOAD_LEVEL_DEG ? stoodUp(there, load.solids) : null;
      return {
        share, obstacleId: met?.id || null, down: lowestAt(mulMat4(end, at)) < lowestAt(at),
        standing: standingAt && { on: null, at: standingAt },
        // Standing up turns it a little, which may be into something.
        blockedBy: standingAt && standingAt !== there ? standsIn(load.solids, there, standingAt, standing(scene, loadId)) : null,
      };
    },
  };
}

/** Which way the truck faces from its own x axis once mounted, degrees. */
function headingOf(part: PartInstance, drive: PartDrive): number {
  const forward = (drive.forwardDeg ?? 90) * RAD;
  const [x, y] = mountPoint(part.mount, [Math.cos(forward), Math.sin(forward), 0]);
  return Math.atan2(y, x) / RAD;
}
