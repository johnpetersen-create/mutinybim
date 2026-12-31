// SPDX-License-Identifier: Apache-2.0
import { copyPlainData } from "@permitzip/bim-kernel";
import type { InUnit, Quantity } from "@permitzip/bim-units";
import { add, exactly, mul, reciprocal, sub, type Interval } from "./interval";
import type { VehiclePiece } from "./move-vehicle";
import { differenceBody, relativeDrive, relativeMeeting, touchWithin } from "./relative-drive";

type Mm = InUnit<"mm">;
type Seconds = InUnit<"s">;
type Degrees = InUnit<"deg">;
type Span<T> = readonly [T, T];

interface TimedPiece extends VehiclePiece {
  readonly x: Span<Mm>;
  readonly y: Span<Mm>;
  readonly z: Span<Mm>;
}

/** Positive speed in SI (m/s). A negative length reverses along the same heading. */
export type TimedVehicleLeg =
  | { readonly kind: "straight"; readonly lengthMm: Mm; readonly speed: Quantity<"velocity"> }
  | { readonly kind: "wait"; readonly durationS: Seconds }
  | { readonly kind: "arc"; readonly side: "left" | "right"; readonly radiusMm: Mm; readonly deg: Degrees; readonly speed: Quantity<"velocity"> };

/** Plain wire values in native units, after any script length and speed conversions.
 * The branded native TimedVehicle below remains available to typed callers. */
export interface TimedVehicleDeclaration {
  readonly id: string;
  readonly pieces: readonly VehiclePiece[];
  readonly start: { readonly x: number; readonly y: number; readonly headingDeg: number };
  readonly startS?: number | Span<number>;
  readonly legs: readonly (
    | { readonly kind: "straight"; readonly lengthMm: number; readonly speed: number }
    | { readonly kind: "wait"; readonly durationS: number }
    | { readonly kind: "arc"; readonly side: "left" | "right"; readonly radiusMm: number; readonly deg: number; readonly speed: number }
  )[];
}
export interface TimedVehicle {
  readonly id: string;
  /** Local x forward, y left, z above the same datum for both vehicles. */
  readonly pieces: readonly TimedPiece[];
  /** Axle position in world mm and heading counterclockwise from +x. */
  readonly start: { readonly x: Mm; readonly y: Mm; readonly headingDeg: Degrees };
  /** Defaults to zero. Any start window (even equal endpoints) is unresolved. */
  readonly startS?: Seconds | Span<Seconds>;
  readonly legs: readonly TimedVehicleLeg[];
}

/** a and b name the respective pieces. A clear gap is a lower bound in
 * millimetres and whenS is a time of closest approach on the shared clock. */
export type TimedVehicleAnswer =
  | { readonly state: "clear"; readonly a: string; readonly b: string; readonly gapMm: Mm; readonly whenS: Seconds }
  | { readonly state: "blocked"; readonly a: string; readonly b: string; readonly gapMm: Mm; readonly bracketS: Span<Seconds> }
  | { readonly state: "not-proven"; readonly reason: string };

const unknown = (reason: string): TimedVehicleAnswer => ({ state: "not-proven", reason });
const finite = Number.isFinite;
const usable = (x: number) => finite(x) && Math.abs(x) <= 1e9; // Same range as a VehicleMove.
const valid = (span: Span<number>) => Array.isArray(span) && span.length === 2 && usable(span[0]) && usable(span[1]) && span[0] < span[1];
const list = (items: readonly unknown[]): boolean => Array.isArray(items);
function onlyFields(value: unknown, fields: readonly string[]): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => fields.includes(key));
}

function startTime(vehicle: TimedVehicleDeclaration): number | string {
  if (!onlyFields(vehicle, ["id", "pieces", "start", "startS", "legs"]) || typeof vehicle.id !== "string" || !vehicle.id.trim())
    return "Give each timed vehicle a named declaration with known fields.";
  if (!onlyFields(vehicle.start, ["x", "y", "headingDeg"]) || !usable(vehicle.start.x) || !usable(vehicle.start.y) || !usable(vehicle.start.headingDeg))
    return "Give each vehicle a finite start position and heading.";
  const t = vehicle.startS;
  if (t === undefined) return 0;
  if (typeof t === "number" && usable(t)) return t;
  return "Give each vehicle a single finite start time in seconds. Start windows are unresolved.";
}

interface Knot { t: number; distance: Interval }
interface Track { knots: Knot[]; drift: Interval; until: number }

function track(vehicle: TimedVehicleDeclaration, start: number, origin: number): Track | string {
  if (!list(vehicle.pieces) || !vehicle.pieces.length || !list(vehicle.legs)) return "Give each vehicle pieces and a list of legs.";
  const names = new Set<string>();
  for (const p of vehicle.pieces) {
    if (!onlyFields(p, ["id", "x", "y", "z"]) || typeof p.id !== "string" || !p.id.trim() || names.has(p.id)) return "Give every piece in a vehicle a distinct name.";
    if (!valid(p.x) || !valid(p.y) || !valid(p.z)) return "Give each piece increasing x, y and z spans in millimetres.";
    names.add(p.id);
  }
  let t = start - origin, time = sub(exactly(start), exactly(origin)), distance = exactly(0);
  if (!usable(t)) return "The start offset exceeds the clock precision available.";
  const knots: Knot[] = [{ t, distance }];
  let speed = 0, error = time[1] - time[0], travel = 0;
  for (const leg of vehicle.legs) {
    let seconds: number, duration: Interval;
    if (leg?.kind === "straight") {
      if (!onlyFields(leg, ["kind", "lengthMm", "speed"]) || !usable(leg.lengthMm) || !finite(leg.speed) || !(leg.speed > 0)) return "Give each straight a finite length and a positive speed in m/s.";
      const mm = Math.abs(leg.lengthMm);
      if (!mm) continue;
      travel += mm;
      const rate = mul(exactly(leg.speed), exactly(1000));
      speed = Math.max(speed, rate[1]);
      seconds = mm / (leg.speed * 1000);
      duration = mul(exactly(mm), reciprocal(rate));
      distance = add(distance, exactly(leg.lengthMm));
    } else if (leg?.kind === "wait") {
      if (!onlyFields(leg, ["kind", "durationS"]) || !usable(leg.durationS) || leg.durationS < 0) return "Give each wait a finite, nonnegative duration in seconds.";
      if (!leg.durationS) continue;
      seconds = leg.durationS;
      duration = exactly(seconds);
    } else if (leg?.kind === "arc") return "Arcs change the heading. Only straights and waits are supported.";
    else return "Each timed leg must be a straight or a wait.";
    time = add(time, duration);
    if (!usable(travel) || !usable(t + seconds) || !finite(time[1]) || !(t + seconds > t)) return "The route exceeds the distance or clock precision available.";
    t += seconds;
    error = Math.max(error, time[1] - time[0]);
    knots.push({ t, distance });
  }
  // Moving each exact knot onto its rounded time shifts every intermediate
  // time by at most the largest knot error (linear interpolation). The true
  // path is speed-Lipschitz, including across reversals and parked intervals.
  const drift = mul([-error, error], exactly(speed));
  if (!(drift[1] <= 0.001)) return "The clock is too coarse to bound this vehicle's position to 0.001 mm.";
  return { knots, drift, until: time[1] };
}

/** Each merged interval is a single relative translation. Before the first
 * knot and after the last, the distance is constant. */
function clock(a: TimedVehicleDeclaration, b: TimedVehicleDeclaration, x: Track, y: Track) {
  const frame = relativeDrive(a.start, b.start);
  function distance({ knots, drift }: Track, i: number, t: number) {
    const before = knots[i - 1], after = knots[i];
    if (!before) return drift;
    if (!after || t === before.t) return add(before.distance, drift);
    const f = mul(sub(exactly(t), exactly(before.t)), reciprocal(sub(exactly(after.t), exactly(before.t))));
    return add(add(before.distance, mul(f, sub(after.distance, before.distance))), drift);
  }
  let i = 0, j = 0;
  const at = (t: number) => ({ t, position: frame.at(distance(x, i, t), distance(y, j, t)) });
  const times = [];
  while (i < x.knots.length || j < y.knots.length) {
    const t = Math.min(x.knots[i]?.t ?? Infinity, y.knots[j]?.t ?? Infinity);
    if (x.knots[i]?.t === t) i++;
    if (y.knots[j]?.t === t) j++;
    times.push(at(t));
  }
  // Include the latest possible finish, even if rounding put both last knots earlier.
  times.push(at(Math.max(x.until, y.until)));
  return { forward: frame.forward, times };
}

// A vehicle name can be reused, as can the piece names on two copies.
// Order those copies by the validated geometry and motion only. Equal
// keys mean identical sweeps, so the first piece meets itself at the start.
function placementKey(vehicle: TimedVehicleDeclaration, path: Track) {
  const { x, y, headingDeg } = vehicle.start;
  return JSON.stringify([
    vehicle.pieces.map(p => [p.id, ...p.x, ...p.y, ...p.z]),
    x, y, headingDeg, path.knots, path.drift, path.until,
  ]);
}

/** Check from the earlier start through the later finish. Touching counts
 * as contact, and so does a gap of up to 1e-7 mm on any face (a little more
 * once a coordinate passes 100 km), since one place given in two units can
 * differ that much.
 * A blocked bracket encloses the first contact and is at most 1 ms wide.
 * Ties follow piece order, comparing vehicles by ID and then placement. */
export function checkTimedVehiclePair(left: TimedVehicleDeclaration, right: TimedVehicleDeclaration): TimedVehicleAnswer {
  try {
    const invalid = (): never => { throw Error("non-plain timed vehicle data"); };
    const [a, b] = copyPlainData([left, right] as const, invalid, { depth: 12, entries: 16384, characters: 65536 });
    return checkDeclaredPair(a, b);
  } catch { return unknown("The declared vehicle or clock is malformed or exceeds the precision available."); }
}

function checkDeclaredPair(a: TimedVehicleDeclaration, b: TimedVehicleDeclaration): TimedVehicleAnswer {
  const ta = startTime(a), tb = startTime(b);
  if (typeof ta === "string") return unknown(ta);
  if (typeof tb === "string") return unknown(tb);
  const origin = Math.min(ta, tb), x = track(a, ta, origin), y = track(b, tb, origin);
  if (typeof x === "string") return unknown(x);
  if (typeof y === "string") return unknown(y);
  if (a.pieces.length * b.pieces.length * (x.knots.length + y.knots.length) > 16384)
    return unknown("The declared piece/clock intervals exceed the supported work budget.");
  const reverse = a.id === b.id ? placementKey(a, x) > placementKey(b, y) : a.id > b.id;
  if (!reverse) return checkInOrder(a, b, x, y, origin);
  const result = checkInOrder(b, a, y, x, origin);
  return result.state === "not-proven" ? result : { ...result, a: result.b, b: result.a };
}

function checkInOrder(a: TimedVehicleDeclaration, b: TimedVehicleDeclaration, x: Track, y: Track, origin: number): TimedVehicleAnswer {
  const { forward, times } = clock(a, b, x, y);
  let lower = Infinity, possible = Infinity, doubt = Infinity;
  let firstBy = Infinity;
  const contacts: { a: string; b: string; enter: number; by: number }[] = [];
  const clearances: { a: string; b: string; gap: number; lower: number; when: number }[] = [];
  let minimum = Infinity;
  const touch = touchWithin(a.start.x, a.start.y, b.start.x, b.start.y);
  for (const p of a.pieces) for (const q of b.pieces) {
    const body = differenceBody(p, q, forward, touch);
    for (let i = 1; i < times.length; i++) {
      const before = times[i - 1], after = times[i];
      if (!before || !after || before.t > firstBy) break;
      const result = relativeMeeting(body, before.position, after.position);
      if (result.kind === "contact") {
        const dt = sub(exactly(after.t), exactly(before.t));
        const enter = add(exactly(before.t), mul(dt, exactly(result.earliest)))[0];
        possible = Math.min(possible, enter);
        if (finite(result.by)) {
          const by = add(exactly(before.t), mul(dt, exactly(result.by)))[1];
          if (enter <= firstBy) contacts.push({ a: p.id, b: q.id, enter, by });
          firstBy = Math.min(firstBy, by);
        } else doubt = Math.min(doubt, enter);
      } else {
        if (!(result.lower > 0)) doubt = Math.min(doubt, before.t);
        lower = Math.min(lower, result.lower);
        const when = before.t + (after.t - before.t) * result.fraction;
        minimum = Math.min(minimum, result.gap);
        if (result.lower <= minimum) clearances.push({ a: p.id, b: q.id, gap: result.gap, lower: result.lower, when });
      }
    }
  }
  // The tightest upper bound limits which pairs can have touched first.
  // Outward rounding can give coincident hits different upper bounds. Keep
  // the first pair in declaration order whose interval still admits that time.
  const first = contacts.find(hit => hit.enter <= firstBy);
  if (first && first.by <= doubt) {
    const lo = Math.max(origin, add(exactly(origin), exactly(possible))[0]);
    const hi = add(exactly(origin), exactly(first.by))[1];
    if (hi - lo <= 0.001) return { state: "blocked", a: first.a, b: first.b, gapMm: 0 as Mm, bracketS: [lo as Seconds, hi as Seconds] };
    return unknown("The first contact could not be narrowed to one millisecond.");
  }
  // Outward rounding also changes nominal gaps for translated copies. Select
  // the first candidate whose interval admits the tightest nominal gap.
  // Compare against the global minimum so successive near ties cannot drift.
  const closest = clearances.find(row => row.lower <= minimum && row.gap - lower <= 0.005);
  if (doubt === Infinity && closest && lower > 0)
    return { state: "clear", a: closest.a, b: closest.b, gapMm: lower as Mm, whenS: (origin + closest.when) as Seconds };
  return unknown("Rounding prevents a reliable first contact or minimum gap.");
}
