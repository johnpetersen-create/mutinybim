import type * as THREE from "three";
import type { HandHold, Held } from "./walk-grip";
import { RUNG_HALF_M } from "./walk-climb";
import { handGrip, METRES, still } from "./walk-hold";

/** A climber on a run of rungs, as their hands need it. */
export interface OnRungs {
  /** Up a rung and into it, level and one metre long. */
  readonly dir: { readonly x: number; readonly z: number };
  /** Feet, scene metres. */
  readonly footY: number;
  /** The rungs the hand on this side (-1 left, 1 right) could take, highest first: the middle of each, where the hand goes. */
  rungs(side: -1 | 1): readonly THREE.Vector3[];
}

/** How far above the feet a rung is when a hand lets go of it, and the furthest up it takes one: either side of the eyes, so the climber sees their hands work. */
const LOW_M = 1.25;
const HIGH_M = 2.05;
/** The same rung, seen a frame later. */
const SAME_M = 0.03;

/**
 * The hands of someone on a ladder. Each keeps its rung while the body goes
 * past it, then takes the next one the other hand doesn't have, so they go up
 * and down it hand over hand.
 */
export class RungHands {
  private readonly at: [number | null, number | null] = [null, null];
  private held: Held = [null, null];
  private foot = NaN;

  /** What each hand holds now. Null off the ladder. */
  holding(on: OnRungs | null): Held | null {
    if (!on) {
      this.at.fill(null);
      this.foot = NaN;
      return null;
    }
    if (on.footY === this.foot) return this.held;
    // Down is the way to go when the feet are lower than they were.
    const down = on.footY < this.foot;
    this.foot = on.footY;
    const inReach = (y: number) => y >= on.footY + LOW_M && y <= on.footY + HIGH_M;
    if (this.at.every((y) => y !== null && inReach(y))) return this.held;
    const next: [HandHold | null, HandHold | null] = [this.held[0], this.held[1]];
    for (const hand of [1, 0] as const) {
      const y = this.at[hand];
      if (y !== null && inReach(y)) continue;
      const other = this.at[1 - hand] ?? null;
      const free = on.rungs(hand ? 1 : -1).filter((rung) => inReach(rung.y) && (other === null || Math.abs(rung.y - other) > SAME_M));
      const rung = down ? free.at(-1) : free[0];
      this.at[hand] = rung?.y ?? null;
      next[hand] = rung ? take(rung, on.dir) : null;
    }
    return (this.held = next);
  }
}

function take({ x, y, z }: THREE.Vector3, dir: OnRungs["dir"]): HandHold {
  const grip = handGrip({ kind: "bar", at: [x * 1000, y * 1000, z * 1000], out: [-dir.x, 0, -dir.z], along: [-dir.z, 0, dir.x], thicknessMm: 2000 * RUNG_HALF_M }, METRES);
  return { grip, frame: still(), seconds: Infinity };
}
