import type { HandHold, Held } from "./walk-grip";
import { heightOf, placeOf, type HandRange } from "./walk-climb";

/** Someone climbing, as their hands need it. */
export interface Climbing {
  /** Their eyes, scene metres. Null while they climb nothing. */
  climbingAt(): number | null;
  /** Changes each time what they climb has been drawn again and is still there. */
  climbDrawn(): number;
  /** What the hand on this side (-1 left, 1 right) could take. */
  handhold(side: -1 | 1, range: HandRange): HandHold | null;
  /** The climb over an edge they are on, the same object until they are up. Null at any other time. */
  pullingUp(): object | null;
  /** Where the hand on this side goes on that edge. */
  edgeHold(side: -1 | 1): HandHold | null;
}

/**
 * How far above and below the eyes a hand takes and leaves a hold. It sets out
 * above the view and closes as the hold comes into it, so the climber sees it
 * grip and go by.
 */
const HIGH_M = 0.42;
const LOW_M = -0.34;
/** With nothing better to take, a hand stays this much longer. */
const STRETCH_M = 0.22;
/** It looks again after the body has gone this far. */
const LOOK_M = 0.04;
/** After an edit, a hold this near to where it was is the same one. */
const STAYED_M = 0.004;
/** A hand hurries to its next hold (s). */
const HAND_OVER_SECONDS = 0.13;

/**
 * The hands of someone climbing. Each keeps its hold while the body goes past
 * it, then takes the next one the other hand doesn't have, so they go up and
 * down hand over hand. While they hang still nothing is looked for, except
 * once after each edit, when a hold may have moved from under a hand.
 */
export class ClimbingHands {
  private readonly at: [number | null, number | null] = [null, null];
  private held: Held = [null, null];
  private eye = NaN;
  private looked = NaN;
  private drawn = 0;
  private over: object | null = null;

  /** What each hand holds now. Null while climbing nothing. */
  holding(walk: Climbing): Held | null {
    const over = walk.pullingUp();
    if (over) {
      if (over === this.over) return this.held;
      // Both hands go on the edge and stay, and the body comes up past them.
      this.over = over;
      this.at.fill(null);
      return (this.held = [climbed(walk.edgeHold(-1)) ?? this.held[0], climbed(walk.edgeHold(1)) ?? this.held[1]]);
    }
    if (this.over) {
      this.over = null;
      this.held = [null, null];
    }
    const eye = walk.climbingAt();
    if (eye === null) {
      if (Number.isNaN(this.eye)) return null;
      this.at.fill(null);
      this.held = [null, null];
      this.eye = this.looked = NaN;
      return null;
    }
    const drawn = walk.climbDrawn();
    if (drawn !== this.drawn && !Number.isNaN(this.eye)) this.lookAgain(walk, eye);
    this.drawn = drawn;
    if (eye === this.eye) return this.held;
    const down = eye < this.eye;
    this.eye = eye;
    // The hand that is further behind goes first.
    const [left, right] = this.at;
    const first = (left ?? -Infinity) < (right ?? -Infinity) !== down ? 0 : 1;
    let changed: [HandHold | null, HandHold | null] | null = null;
    let looked = false;
    for (const hand of [first, 1 - first] as const) {
      const y = this.at[hand] ?? null;
      const off = y === null ? NaN : y - eye;
      if (off >= LOW_M && off <= HIGH_M) continue;
      const gone = !(off >= LOW_M - STRETCH_M && off <= HIGH_M + STRETCH_M);
      if (Math.abs(eye - this.looked) < LOOK_M && !(gone && y !== null)) continue;
      looked = true;
      const next = walk.handhold(hand ? 1 : -1, { low: eye + LOW_M, high: eye + HIGH_M, want: eye + (down ? LOW_M : HIGH_M), taken: this.at[1 - hand] ?? null });
      if (!next && !gone) continue;
      changed ??= [this.held[0], this.held[1]];
      changed[hand] = climbed(next);
      this.at[hand] = next && heightOf(next);
    }
    if (looked) this.looked = eye;
    return changed ? (this.held = changed) : this.held;
  }

  /** What was climbed has been drawn again: a hand stays on what is still there, and takes what is nearest if that moved. */
  private lookAgain(walk: Climbing, eye: number): void {
    let changed: [HandHold | null, HandHold | null] | null = null;
    for (const hand of [0, 1] as const) {
      const y = this.at[hand];
      const was = this.held[hand];
      if (y === null || !was) continue;
      const next = walk.handhold(hand ? 1 : -1, { low: Math.min(y, eye + LOW_M), high: Math.max(y, eye + HIGH_M), want: y, taken: this.at[1 - hand] ?? null });
      const before = placeOf(was).clone();
      if (next && placeOf(next).distanceTo(before) < STAYED_M) continue;
      changed ??= [this.held[0], this.held[1]];
      changed[hand] = climbed(next);
      this.at[hand] = next && heightOf(next);
      // An empty hand takes the next thing the body comes to.
      if (!next) this.looked = NaN;
    }
    if (changed) this.held = changed;
  }
}

const climbed = (hold: HandHold | null): HandHold | null => hold && { ...hold, contact: HAND_OVER_SECONDS, hanging: true };
