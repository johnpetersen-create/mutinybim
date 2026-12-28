import type { PartTypeDefinition } from "../parts";
import { AVATAR_MOTIONS, DEFAULT_AVATAR_MOTION_SECONDS, type AvatarLayer, type AvatarMotion, type PartAvatar } from "./avatar";
import { around, curve, motionCycle, ownValue, type CycleParam } from "./avatar-cycle";

/** What an avatar's wearer did in one frame. */
export interface AvatarStep {
  readonly seconds: number;
  /** Ground covered, millimetres. */
  readonly movedMm: number;
  readonly crouched: boolean;
  /** Off the ground: jumping, falling or flying. */
  readonly airborne: boolean;
  /** In the seat of something they drive. */
  readonly seated?: boolean;
  /** Too far off to see anyone breathe: `layers` and a `still` of several poses don't play, so one who stands still is still. */
  readonly far?: boolean;
  /** While they hold on to something and climb: the height gained, millimetres, less than zero on the way down. Absent: they don't. */
  readonly climbedMm?: number | undefined;
  /** 0 at rest, 1 with a hand out to what they are using. The caller eases it. */
  readonly reach: number;
  /** Up is positive, degrees. */
  readonly lookDeg: number;
  /** How far round the wearer turned, to the left positive, degrees. Absent: not at all. */
  readonly turnedDeg?: number;
}

/** A wearer this fast, millimetres per second, is fully walking. Slower blends with standing still. */
const FULL_WALK_MM_PER_S = 900;
/** Slower than that a walk is part standing still, so its steps are shorter by as much: that keeps a planted foot where it is. Never shorter than this. */
const SHORTEST_STRIDE = 0.2;
/** How fast one motion gives way to another, per second. */
const BLEND_RATE = 9;
/** A body turns after its wearer's look once that is this share of the way to its limit, and until it has nearly caught up. */
const TURN_FROM = 0.6;
const TURN_DONE_DEG = 2;
/** How fast it catches up, per second. */
const TURN_RATE = 5;
/** Ground its feet cover as it turns on the spot, millimetres a degree. */
const TURN_STEP_MM = 2.5;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

interface Track {
  readonly motion: AvatarMotion;
  /** Each parameter the motion moves, with its value all the way round. */
  readonly params: readonly CycleParam[];
  /** 0 to 1, once round. */
  phase: number;
  weight: number;
}

interface LayerTrack {
  readonly layer: AvatarLayer;
  /** What it adds to each parameter all the way round. */
  readonly params: readonly CycleParam[];
  phase: number;
  /** Seconds until it plays again. */
  rest: number;
}

/**
 * One wearer's avatar as they move: the parameter values it takes each frame.
 * It holds no scene. A step costs the parameters its motions and layers name,
 * and makes nothing.
 */
export class AvatarGait {
  private readonly tracks: Track[] = [];
  private readonly rest = new Map<string, number>();
  private readonly layers: readonly LayerTrack[];
  private readonly limits: ReadonlyMap<string, readonly [min: number, max: number]>;
  private readonly look: { readonly name: string; readonly min: number; readonly max: number } | null = null;
  private readonly turn: { readonly name: string; readonly min: number; readonly max: number } | null = null;
  private readonly values: Record<string, number> = {};
  private chance: number;
  private behind = 0;
  private turning = false;
  private looked = NaN;
  private wasFar = false;
  /** Whether the last step changed anything. Where it didn't, the pose drawn for the step before still stands. */
  moving = true;

  /** `wearer`: any whole number, another for each wearer, so two of one type don't breathe and blink as one. */
  constructor(definition: PartTypeDefinition, avatar: PartAvatar, wearer = 0) {
    const own = (name: string) => ownValue(definition, name);
    this.chance = Math.imul(wearer + 1, 0x9e3779b1) >>> 0;
    // A later one wins where two move the same joint: walking over standing, a crouch over a walk, a flight over both, a climb or a seat over that, a reach over all.
    for (const when of AVATAR_MOTIONS) {
      const motion = avatar.motions?.find((m) => m.when === when);
      if (!motion) continue;
      const params = motionCycle(definition, avatar, motion);
      for (const { name } of params) this.rest.set(name, own(name));
      this.tracks.push({ motion, params, phase: 0, weight: when === "still" ? 1 : 0 });
    }
    this.layers = (avatar.layers ?? []).map((layer) => {
      const names = [...new Set(layer.poses.flatMap((p) => Object.keys(p.values)))];
      for (const name of names) this.rest.set(name, own(name));
      // One that rests between starts and ends there.
      const params = names.map((name) => curve(name, [...(layer.restSeconds ? [0] : []), ...layer.poses.map((p) => (p.values[name] ?? own(name)) - own(name))]));
      return { layer, params, phase: layer.restSeconds ? 0 : this.random(), rest: this.restOf(layer) * this.random() };
    });
    this.limits = new Map(definition.instanceParams.map((p) => [p.name, [p.min ?? -Infinity, p.max ?? Infinity]]));
    const follows = (name: string | undefined) => {
      if (name === undefined) return null;
      const [min, max] = this.limits.get(name) ?? [];
      return { name, min: Math.max(min ?? -90, -90), max: Math.min(max ?? 90, 90) };
    };
    this.look = follows(avatar.look);
    this.turn = follows(avatar.turn);
  }

  /** How far its body stands turned from where its wearer looks, to the right positive, degrees. */
  get behindDeg(): number {
    return this.behind;
  }

  /** The same numbers for the same wearer every time. */
  private random(): number {
    this.chance = (Math.imul(this.chance, 1664525) + 1013904223) >>> 0;
    return this.chance / 2 ** 32;
  }

  private restOf({ restSeconds }: AvatarLayer): number {
    return restSeconds ? restSeconds[0] + (restSeconds[1] - restSeconds[0]) * this.random() : 0;
  }

  /** Let the body follow the look, and say how far it turned to. */
  private follow(turnedDeg: number, moving: boolean, seconds: number): number {
    const { turn } = this;
    if (!turn) return 0;
    const meant = this.behind + turnedDeg;
    // Past what the neck can do, the body goes along at once.
    let next = clamp(meant, turn.min, turn.max);
    const far = next < 0 ? next / Math.min(-1, turn.min) : next / Math.max(1, turn.max);
    this.turning = Math.abs(next) > TURN_DONE_DEG && (this.turning || far > TURN_FROM);
    if (moving || this.turning) next *= Math.exp(-TURN_RATE * Math.max(0, seconds));
    this.behind = next;
    return Math.abs(meant - next);
  }

  /** The values now. The same object every time. */
  step({ seconds, movedMm: went, crouched, airborne, climbedMm, seated = false, far = false, reach, lookDeg, turnedDeg = 0 }: AvatarStep): Readonly<Record<string, number>> {
    const { values } = this;
    for (const [name, value] of this.rest) values[name] = value;
    const movedMm = went + this.follow(turnedDeg, seconds > 0 && went / seconds > FULL_WALK_MM_PER_S / 4, seconds) * TURN_STEP_MM;
    const speed = seconds > 0 ? movedMm / seconds : 0;
    let moving = this.turning || turnedDeg !== 0 || lookDeg !== this.looked || far !== this.wasFar;
    this.looked = lookDeg;
    this.wasFar = far;
    const ease = 1 - Math.exp(-BLEND_RATE * Math.max(0, seconds));
    for (const track of this.tracks) {
      const { motion, params } = track;
      const goal = motion.when === "still" ? 1
        : motion.when === "sit" ? Number(seated)
        : motion.when === "walk" ? (airborne || seated ? 0 : Math.min(1, speed / FULL_WALK_MM_PER_S))
        : motion.when === "crouch" ? Number(crouched && !airborne && !seated)
        : motion.when === "climb" ? Number(climbedMm !== undefined && !seated)
        : Number(airborne);
      const calm = far && motion.when === "still";
      const covered = motion.when === "climb" ? climbedMm ?? 0 : movedMm;
      const before = track.weight;
      track.weight = motion.when === "use" ? reach : Math.abs(goal - before) < 1e-3 ? goal : before + (goal - before) * ease;
      moving ||= track.weight !== before || (track.weight > 0 && !calm && motion.poses.length > 1 && (motion.strideMm === undefined || covered !== 0));
      const turns = calm ? 0 : motion.strideMm !== undefined ? covered / (motion.strideMm * (motion.plants?.length ? Math.max(SHORTEST_STRIDE, track.weight) : 1)) : seconds / (motion.seconds ?? DEFAULT_AVATAR_MOTION_SECONDS);
      // A reach starts from its first pose each time.
      track.phase = motion.when === "use" && reach === 0 ? 0 : (((track.phase + turns) % 1) + 1) % 1;
      if (track.weight < 1e-3) continue;
      for (const { name, at, min, max } of params) {
        const from = values[name] ?? 0;
        values[name] = from + (around(at, track.phase, min, max) - from) * track.weight;
      }
    }
    if (!far) for (const track of this.layers) {
      const { layer, params } = track;
      if (track.rest > 0) { track.rest -= seconds; continue; }
      track.phase += seconds / layer.seconds;
      if (track.phase >= 1) {
        track.phase %= 1;
        track.rest = this.restOf(layer);
        if (layer.restSeconds) { track.phase = 0; moving = true; continue; }
      }
      moving = true;
      for (const { name, at, min, max } of params) values[name] = clamp((values[name] ?? 0) + around(at, track.phase, min, max), ...(this.limits.get(name) ?? ([-Infinity, Infinity] as const)));
    }
    if (this.turn) values[this.turn.name] = this.behind;
    if (this.look) values[this.look.name] = clamp(lookDeg, this.look.min, this.look.max);
    this.moving = moving;
    return values;
  }
}
