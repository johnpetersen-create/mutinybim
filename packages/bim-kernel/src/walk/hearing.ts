import { z } from "zod";
import type { Vec2 } from "../types";
import type { Point3 } from "../view3d";

/** Someone listening. World millimetres, like the model. */
export interface SoundListener {
  readonly at: Point3;
  /** The way they face, seen from above. Any length. */
  readonly facing: Vec2;
}

/** How far a sound carries. */
export interface HearingRange {
  /** This close, it is as loud as it gets. */
  readonly fullWithinMm: number;
  /** From here on it stays at `faintest`. */
  readonly faintFromMm: number;
  /** The volume it never drops below, 0 to 1. With 0 it can't be heard from `faintFromMm` on. */
  readonly faintest: number;
}

/** How a sound reaches a listener. */
export interface Heard {
  /** 0 (silent) to 1 (full). */
  readonly volume: number;
  /** -1 (left) to 1 (right). 0 is ahead, behind, above or below. */
  readonly balance: number;
}

/** People talking: full volume across a table, and still there from the far end of a building. */
export const TALKING_RANGE: HearingRange = { fullWithinMm: 3000, faintFromMm: 30_000, faintest: 0.2 };

/** A game's own sounds, such as a bell: they carry further than talk, and end. */
export const GAME_SOUND_RANGE: HearingRange = { fullWithinMm: 5000, faintFromMm: 40_000, faintest: 0 };

/**
 * How far voices and sounds carry to someone in a game, or in one of its
 * places. What it leaves out is as for people talking (`TALKING_RANGE`). It
 * can't say how quiet they get: voices never go below that range's `faintest`.
 */
export interface WalkHearing {
  /** This close, everyone is at full volume. */
  readonly fullWithinMm?: number;
  /** From here on, voices are at their quietest and a game's own sounds are gone. */
  readonly faintFromMm?: number;
}

export const walkHearingSchema: z.ZodType<WalkHearing> = z.looseObject({
  fullWithinMm: z.number().finite().min(500).max(100_000).optional(),
  faintFromMm: z.number().finite().min(1000).max(500_000).optional(),
}).refine((hearing) => { const { fullWithinMm, faintFromMm } = hearingRange(hearing); return faintFromMm > fullWithinMm; }, {
  message: `faintFromMm must be greater than fullWithinMm: raise faintFromMm (${TALKING_RANGE.faintFromMm} when left out) or lower fullWithinMm (${TALKING_RANGE.fullWithinMm} when left out)`,
});

/** The distances a setting asks for, or `usual` without one. How quiet it gets is always `usual`'s. */
export function hearingRange(hearing: WalkHearing | undefined, usual: HearingRange = TALKING_RANGE): HearingRange {
  if (!hearing) return usual;
  const { fullWithinMm = TALKING_RANGE.fullWithinMm, faintFromMm = TALKING_RANGE.faintFromMm } = hearing;
  return { fullWithinMm, faintFromMm, faintest: usual.faintest };
}

/** Even far off to one side, the other ear hears some of it. */
const WIDEST = 0.8;

/**
 * How loud a sound is where someone stands, and from which side it comes.
 *
 * Distance is the straight line, storeys included, and walls don't count. The
 * volume falls by how many times further away it is, as loudness does, and
 * eases in and out so nothing jumps at either end. The side is how far off the line of
 * sight it is, so it passes smoothly through the middle behind the listener
 * and fades to the middle as they come together.
 */
export function heardFrom(listener: SoundListener, sound: Point3, range: HearingRange): Heard {
  const x = sound.x - listener.at.x;
  const y = sound.y - listener.at.y;
  const distance = Math.hypot(x, y, sound.z - listener.at.z);
  const facing = Math.hypot(listener.facing.x, listener.facing.y);
  const near = Math.max(range.fullWithinMm, 1);
  const toRight = facing > 0 ? (x * listener.facing.y - y * listener.facing.x) / facing : 0;
  return { volume: volumeAt(distance, near, range), balance: (WIDEST * toRight) / Math.hypot(distance, near) };
}

function volumeAt(distance: number, near: number, { faintFromMm, faintest }: HearingRange): number {
  if (distance <= near) return 1;
  if (distance >= faintFromMm) return faintest;
  const t = Math.log(distance / near) / Math.log(faintFromMm / near);
  return 1 - (1 - faintest) * t * t * (3 - 2 * t);
}

/** What each ear gets of it: the one on its side hears it at its volume, and the other less. */
export function earsOf({ volume, balance }: Heard): { readonly left: number; readonly right: number } {
  const other = volume * Math.tan(((1 - Math.abs(balance)) * Math.PI) / 4);
  return balance < 0 ? { left: volume, right: other } : { left: other, right: volume };
}
