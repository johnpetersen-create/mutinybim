import { paramValue, type PartTypeDefinition } from "../parts";
import type { AvatarMotion, AvatarPlant, PartAvatar } from "./avatar";
import { partPoser } from "./engine";
import { must } from "./must";
import { apply } from "./resolve-2";
import { finishSteps, type Steps } from "../steps";

/** One parameter over one time round of a motion, at evenly spaced moments. */
export interface CycleParam {
  readonly name: string;
  readonly at: readonly number[];
  readonly min: number;
  readonly max: number;
}

/** Moments one time round is worked out at when points are held to the ground. */
const MOMENTS = 32;
/** Rounds of solving at each. The one before starts it close, so few are needed. */
const ROUNDS = 5;
/** Another round isn't worth it once one turns every joint less than this. */
const THERE_DEG = 0.01;
/** What a degree or a millimetre away from the drawn pose is worth, against a millimetre off the ground. */
const STAY_NEAR = 0.35;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** A closed smooth curve through the values. It never leaves their range, so a joint stays between poses the type was checked at. */
export function around(at: readonly number[], phase: number, min: number, max: number): number {
  const n = at.length;
  const u = phase * n;
  const i = Math.floor(u);
  const t = u - i;
  const read = (k: number) => at[(k + n) % n] ?? 0;
  const a = read(i);
  const b = read(i + 1);
  const ta = (b - read(i - 1)) / 2;
  const tb = (read(i + 2) - a) / 2;
  const t2 = t * t;
  const t3 = t2 * t;
  return clamp((2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * ta + (3 * t2 - 2 * t3) * b + (t3 - t2) * tb, min, max);
}

export function curve(name: string, at: readonly number[]): CycleParam {
  return { name, at, min: Math.min(...at), max: Math.max(...at) };
}

/** A part's own value for a parameter, before anything moves it. */
export function ownValue(definition: PartTypeDefinition, name: string): number {
  const value = paramValue(definition, {}, name);
  return typeof value === "number" ? value : 0;
}

const known = new WeakMap<AvatarMotion, readonly CycleParam[]>();

/**
 * What a motion does to each parameter it moves. Where it holds points to the
 * ground, its poses are altered here, once for a type, so that a wearer who
 * walks at any speed has them where they landed: a frame costs nothing more.
 */
export function motionCycle(definition: PartTypeDefinition, avatar: PartAvatar, motion: AvatarMotion): readonly CycleParam[] {
  return finishSteps(cycleSteps(definition, avatar, motion));
}

/** Every motion's cycle, worked out in small steps. Afterwards `motionCycle` finds them. */
export function* avatarSteps(definition: PartTypeDefinition, avatar: PartAvatar): Steps<void> {
  for (const motion of avatar.motions ?? []) yield* cycleSteps(definition, avatar, motion);
}

function* cycleSteps(definition: PartTypeDefinition, avatar: PartAvatar, motion: AvatarMotion): Steps<readonly CycleParam[]> {
  const held = known.get(motion);
  if (held) return held;
  const names = [...new Set(motion.poses.flatMap((p) => Object.keys(p.values)))];
  const drawn = names.map((name) => curve(name, motion.poses.map((p) => p.values[name] ?? ownValue(definition, name))));
  const { plants = [], strideMm } = motion;
  const cycle = plants.length > 0 && strideMm !== undefined ? yield* planted(definition, avatar, drawn, plants, strideMm) : drawn;
  known.set(motion, cycle);
  return cycle;
}

function* planted(definition: PartTypeDefinition, avatar: PartAvatar, drawn: readonly CycleParam[], plants: readonly AvatarPlant[], strideMm: number): Steps<readonly CycleParam[]> {
  const pose = partPoser(definition);
  if (!pose) return drawn;
  const free = [...new Set(plants.flatMap((p) => p.with))];
  const names = [...new Set([...drawn.map((c) => c.name), ...free])];
  const still = avatar.motions?.find((m) => m.when === "still")?.poses[0]?.values ?? {};
  const limits = new Map(definition.instanceParams.map((p) => [p.name, [p.min ?? -Infinity, p.max ?? Infinity] as const]));
  const shape = new Map(drawn.map((c) => [c.name, c]));
  const at = Array.from({ length: MOMENTS }, (_, i) => Object.fromEntries(names.map((name) => {
    const c = shape.get(name);
    return [name, c ? around(c.at, i / MOMENTS, c.min, c.max) : ownValue(definition, name)];
  })));
  type Point = readonly [number, number, number];
  const points = (values: Readonly<Record<string, number>>, of: readonly AvatarPlant[]): readonly Point[] | null => {
    const bodies = pose({ ...still, ...values }, new Set(of.map((p) => p.body)));
    if (!bodies) return null;
    const placed = new Map(bodies.map((b) => [b.id, b.transform]));
    const out: Point[] = [];
    for (const { body, at: { x, y, z } } of of) {
      const m = placed.get(body);
      if (!m) return null;
      out.push(apply(m, [x, y, z]));
    }
    return out;
  };
  /** How far round a moment is for a plant, on from the start of its hold. Null outside it. */
  const during = (p: AvatarPlant, i: number): number | null => {
    const u = i / MOMENTS;
    return u >= p.from && u <= p.to ? u : u + 1 <= p.to ? u + 1 : null;
  };

  // Where each held body lands: as near as it can be, all the way through, to where the poses had it.
  const landing = new Map<string, { x: number; y: number; n: number }>();
  for (const [i, values] of at.entries()) {
    yield;
    const now = plants.flatMap((p) => { const u = during(p, i); return u === null ? [] : [{ p, u }]; });
    for (const [k, point] of (points(values, now.map(({ p }) => p)) ?? []).entries()) {
      const { p, u } = must(now[k]);
      const sum = landing.get(p.body) ?? { x: 0, y: 0, n: 0 };
      landing.set(p.body, { x: sum.x + point[0] - p.at.x + strideMm * u, y: sum.y + point[1] - p.at.y, n: sum.n + 1 });
    }
  }

  const change = free.map(() => new Array<number | null>(MOMENTS).fill(null));
  let last = free.map(() => 0);
  for (const [i, values] of at.entries()) {
    const now = plants.flatMap((p) => { const u = during(p, i); return u === null ? [] : [{ p, u }]; });
    if (now.length === 0) { last = free.map(() => 0); continue; }
    const of = now.map(({ p }) => p);
    const goal = now.map(({ p, u }): Point => {
      const { x, y, n } = landing.get(p.body) ?? { x: 0, y: 0, n: 1 };
      return [p.at.x + x / n - strideMm * u, p.at.y + y / n, p.at.z];
    });
    const may = free.map((name) => of.some((p) => p.with.includes(name)));
    // Never past what a joint can do, so it leaves a limit as soon as it can.
    const room = free.map((name) => {
      const [own, [min, max]] = [values[name] ?? 0, limits.get(name) ?? [-Infinity, Infinity]];
      return { down: min - own, up: max - own };
    });
    const within = (by: readonly number[]) => room.map(({ down, up }, k) => clamp(by[k] ?? 0, down, up));
    /** One degree, the way the joint still has room. */
    const nudge = (by: readonly number[], k: number) => ((by[k] ?? 0) + 1 > (room[k]?.up ?? Infinity) ? -1 : 1);
    const moved = (by: readonly number[]) => ({ ...values, ...Object.fromEntries(free.map((name, k) => [name, (values[name] ?? 0) + (by[k] ?? 0)])) });
    const off = (by: readonly number[]): number[] | null => points(moved(by), of)?.flatMap((p, k) => p.map((v, c) => v - (must(goal[k])[c] ?? 0))) ?? null;
    let by = within(last.map((v, k) => (may[k] ? v : 0)));
    for (let round = 0; round < ROUNDS; round++) {
      yield;
      const miss = off(by);
      if (!miss) break;
      const slopes = free.map((_, k) => (may[k] ? off(by.map((v, j) => (j === k ? v + nudge(by, k) : v)))?.map((v, r) => (v - (miss[r] ?? 0)) * nudge(by, k)) ?? null : null));
      // Least squares: near the ground first, near the drawn pose second.
      const rows = free.map((_, a) => [...free.map((_, b) => (a === b ? STAY_NEAR ** 2 : 0) + dot(slopes[a], slopes[b])), -dot(slopes[a], miss) - STAY_NEAR ** 2 * (by[a] ?? 0)]);
      const step = solved(rows);
      const next = within(by.map((v, k) => (slopes[k] ? v + (step[k] ?? 0) : v)));
      const there = next.every((v, k) => Math.abs(v - (by[k] ?? 0)) < THERE_DEG);
      by = next;
      if (there) break;
    }
    last = by;
    const stands = moved(by);
    if (off(by)) free.forEach((name, k) => { if (may[k]) must(change[k])[i] = (stands[name] ?? 0) - (values[name] ?? 0); });
  }

  return names.map((name) => {
    const by = change[free.indexOf(name)];
    const own = at.map((values) => values[name] ?? 0);
    return curve(name, by ? eased(by).map((v, i) => (own[i] ?? 0) + v) : own);
  });
}

export const dot = (a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): number => (a && b ? a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0) : 0);

/** Fill the moments nothing was held at, so each change gives way to the next. */
function eased(by: readonly (number | null)[]): number[] {
  const n = by.length;
  if (by.every((v) => v === null)) return by.map(() => 0);
  return by.map((v, i) => {
    if (v !== null) return v;
    let back = 1, on = 1;
    while (by[(i - back + n) % n] === null) back++;
    while (by[(i + on) % n] === null) on++;
    const t = back / (back + on);
    const s = t * t * (3 - 2 * t);
    return (by[(i - back + n) % n] ?? 0) * (1 - s) + (by[(i + on) % n] ?? 0) * s;
  });
}

/** Gauss's elimination on a small square system, its right side as the last column. */
export function solved(rows: number[][]): number[] {
  const n = rows.length;
  for (let c = 0; c < n; c++) {
    const pivot = rows.reduce((best, row, r) => (r >= c && Math.abs(row[c] ?? 0) > Math.abs(rows[best]?.[c] ?? 0) ? r : best), c);
    const top = must(rows[pivot]);
    rows[pivot] = must(rows[c]);
    rows[c] = top;
    for (const row of rows.slice(c + 1)) {
      const f = (row[c] ?? 0) / (top[c] ?? 0);
      for (let k = c; k <= n; k++) row[k] = (row[k] ?? 0) - f * (top[k] ?? 0);
    }
  }
  const out = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    const row = must(rows[r]);
    out[r] = ((row[n] ?? 0) - row.slice(r + 1, n).reduce((sum, v, k) => sum + v * (out[r + 1 + k] ?? 0), 0)) / (row[r] ?? 0);
  }
  return out;
}
