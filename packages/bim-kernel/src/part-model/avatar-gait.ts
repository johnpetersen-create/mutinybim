import { paramValue, type PartTypeDefinition } from "../parts";
import { AVATAR_MOTIONS, DEFAULT_AVATAR_MOTION_SECONDS, type AvatarMotion, type PartAvatar } from "./avatar";

/** What an avatar's wearer did in one frame. */
export interface AvatarStep {
  readonly seconds: number;
  /** Ground covered, millimetres. */
  readonly movedMm: number;
  readonly crouched: boolean;
  /** Off the ground: jumping, falling or flying. */
  readonly airborne: boolean;
  /** 0 at rest, 1 with a hand out to what they are using. The caller eases it. */
  readonly reach: number;
  /** Up is positive, degrees. */
  readonly lookDeg: number;
}

/** A wearer this fast, millimetres per second, is fully walking. Slower blends with standing still. */
const FULL_WALK_MM_PER_S = 900;
/** How fast one motion gives way to another, per second. */
const BLEND_RATE = 9;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

interface Track {
  readonly motion: AvatarMotion;
  /** Each parameter the motion moves, with its value at every pose. */
  readonly params: readonly { readonly name: string; readonly at: readonly number[]; readonly min: number; readonly max: number }[];
  /** 0 to 1, once round the poses. */
  phase: number;
  weight: number;
}

/** A closed smooth curve through the values. It never leaves their range, so a joint stays between poses the type was checked at. */
function around(at: readonly number[], phase: number, min: number, max: number): number {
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

/**
 * One wearer's avatar as they move: the parameter values it takes each frame.
 * It holds no scene. A step costs the parameters its motions name, and makes
 * nothing.
 */
export class AvatarGait {
  private readonly tracks: Track[] = [];
  private readonly rest = new Map<string, number>();
  private readonly look: { readonly name: string; readonly min: number; readonly max: number } | null = null;
  private readonly values: Record<string, number> = {};

  constructor(definition: PartTypeDefinition, avatar: PartAvatar) {
    const own = (name: string) => {
      const value = paramValue(definition, {}, name);
      return typeof value === "number" ? value : 0;
    };
    // A later one wins where two move the same joint: walking over standing, a crouch over a walk, a flight over both, a reach over all.
    for (const when of AVATAR_MOTIONS) {
      const motion = avatar.motions?.find((m) => m.when === when);
      if (!motion) continue;
      const names = new Set(motion.poses.flatMap((p) => Object.keys(p.values)));
      const params = [...names].map((name) => {
        const at = motion.poses.map((p) => p.values[name] ?? own(name));
        return { name, at, min: Math.min(...at), max: Math.max(...at) };
      });
      for (const name of names) this.rest.set(name, own(name));
      this.tracks.push({ motion, params, phase: 0, weight: when === "still" ? 1 : 0 });
    }
    if (avatar.look !== undefined) {
      const param = definition.instanceParams.find((p) => p.name === avatar.look);
      this.look = { name: avatar.look, min: param?.min ?? -90, max: param?.max ?? 90 };
    }
  }

  /** The values now. The same object every time. */
  step({ seconds, movedMm, crouched, airborne, reach, lookDeg }: AvatarStep): Readonly<Record<string, number>> {
    const { values } = this;
    for (const [name, value] of this.rest) values[name] = value;
    const speed = seconds > 0 ? movedMm / seconds : 0;
    const ease = 1 - Math.exp(-BLEND_RATE * Math.max(0, seconds));
    for (const track of this.tracks) {
      const { motion, params } = track;
      const goal = motion.when === "still" ? 1
        : motion.when === "walk" ? (airborne ? 0 : Math.min(1, speed / FULL_WALK_MM_PER_S))
        : motion.when === "crouch" ? Number(crouched && !airborne)
        : Number(airborne);
      track.weight = motion.when === "use" ? reach : track.weight + (goal - track.weight) * ease;
      const turns = motion.strideMm !== undefined ? movedMm / motion.strideMm : seconds / (motion.seconds ?? DEFAULT_AVATAR_MOTION_SECONDS);
      // A reach starts from its first pose each time.
      track.phase = motion.when === "use" && reach === 0 ? 0 : (track.phase + turns) % 1;
      if (track.weight < 1e-3) continue;
      for (const { name, at, min, max } of params) {
        const from = values[name] ?? 0;
        values[name] = from + (around(at, track.phase, min, max) - from) * track.weight;
      }
    }
    if (this.look) values[this.look.name] = clamp(lookDeg, this.look.min, this.look.max);
    return values;
  }
}
