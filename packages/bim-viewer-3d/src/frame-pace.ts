// SPDX-License-Identifier: Apache-2.0
/**
 * Decides how much of the picture a device can keep up with, from how long its
 * frames take. It only counts: what each step leaves out is up to whoever asks.
 */

/** Slower than this, on the whole, and a walk feels like dragging (about 40 frames a second). */
const SLOW_MS = 25;
/** This quick, and a richer picture is worth a try (about 55 frames a second). A screen never shows frames much faster, so time to spare can't be seen, only tried. */
const QUICK_MS = 18;
/** Frames looked at together. One hitch, such as a door's first shadow, never counts. */
const LOOK_AT = 40;
/** Where frames are slow, this many are enough once they have taken this long: nobody should wait for forty. */
const LOOK_AT_LEAST = 9;
const LOOK_MS = 1_500;
/** After a change, the first frames set things up. They say nothing about the ones that follow. */
const SETTLE = 12;
const SETTLE_AT_LEAST = 2;
const SETTLE_MS = 500;
/** Longer than this is a hidden tab or a stop in the debugger, not a slow frame. */
const NOT_A_FRAME_MS = 3_000;
/** How long frames must stay quick before a step up, and at most, after steps up that didn't last. */
const TRY_AFTER_MS = 8_000;
const TRY_AFTER_MOST_MS = 300_000;
/** At the start of a walk nothing has been too slow yet: this many quick frames are enough to try a richer picture. */
const LOOK_AT_START = 15;
/** Where even the least is slow, how long to walk with it before finding out whether a richer picture is any slower. */
const COMPARE_AFTER_MS = 8_000;
/** At ten frames per second or below a comparison itself can stall the walk for several seconds. */
const STALL_MS = 100;
/** Leaving everything out has to make frames at least this much shorter, or the picture isn't what makes them slow. */
const WORTH_IT = 0.85;
/** Then the whole picture comes back, and slow frames change nothing for this long. */
const LEAVE_IT_MS = 300_000;

export class FramePace {
  private readonly times = new Float32Array(LOOK_AT);
  private seen = 0;
  private spentMs = 0;
  private settling = true;
  private quickMs = 0;
  private tryAfterMs = TRY_AFTER_MS;
  /** Set by a step up, until it has lasted. */
  private trying = false;
  private now = 0;
  /** The step a richer picture is wanted at, while what it needs is being made. */
  private wanted: number | null = null;
  /** What a frame took with more in it, when that was last too slow. */
  private richerMs = 0;
  private leaveItMs = 0;
  /** Going up from the least at the start of a walk, until something is too slow. */
  private starting = true;
  private slowMs = 0;
  private stalledAtLeast = false;
  /** What a frame takes with the least, while a richer picture is looked at to compare. */
  private comparedMs = 0;

  /** Even the cheapest step couldn't keep up. */
  get stalled(): boolean {
    return this.stalledAtLeast;
  }

  /** `steps`: how many steps down there are. It starts with the least, so the first pictures come soonest. */
  constructor(private readonly steps: number, private readonly compareWhenSlow = true) {
    this.now = steps;
  }

  /** How many steps down the picture is now, 0 for all of it. */
  get step(): number {
    return this.now;
  }

  /**
   * One frame that was drawn right after another took `ms`. True when `step` or `stalled`
   * changed. Costs the same whatever is drawn. `ready` is asked on each frame
   * while a richer step is wanted, and that waits until it says yes.
   */
  frame(ms: number, ready: (step: number) => boolean = () => true): boolean {
    if (this.wanted !== null && ready(this.wanted)) return this.go(this.wanted);
    if (!(ms > 0) || ms > NOT_A_FRAME_MS) return false;
    this.spentMs += ms;
    if (this.settling) {
      this.seen++;
      if (this.seen < SETTLE && !(this.seen >= SETTLE_AT_LEAST && this.spentMs >= SETTLE_MS)) return false;
      this.settling = false;
      this.seen = this.spentMs = 0;
      return false;
    }
    this.times[this.seen++] = ms;
    if (this.seen < (this.starting ? LOOK_AT_START : LOOK_AT) && !(this.seen >= LOOK_AT_LEAST && this.spentMs >= LOOK_MS)) return false;
    const looked = this.times.subarray(0, this.seen).sort();
    const usual = looked[looked.length >> 1] ?? 0;
    const lookedMs = this.spentMs;
    this.seen = this.spentMs = 0;
    if (this.stalledAtLeast) {
      // Recover at 20 fps so even a screen capped at 30 fps can regain its normal detail.
      if (usual > STALL_MS / 2) return false;
      this.stalledAtLeast = false;
      return true;
    }
    if (usual >= STALL_MS) {
      // The picture can become too slow while shaders for a richer one are still building.
      this.wanted = null;
      this.leaveItMs = this.comparedMs = this.slowMs = 0;
      if (this.now === this.steps) {
        this.stalledAtLeast = true;
        return true;
      }
      return this.down(usual, lookedMs, ready);
    }
    if (this.wanted !== null) return false;
    if (this.leaveItMs > 0) {
      this.leaveItMs -= lookedMs;
      return false;
    }
    if (this.comparedMs > 0) return this.compare(usual, ready);
    if (usual > SLOW_MS) return this.down(usual, lookedMs, ready);
    this.slowMs = 0;
    if (usual > QUICK_MS || this.now === 0) {
      this.quickMs = 0;
      // At the full picture and still in time: whatever was tried has lasted.
      if (usual <= QUICK_MS) this.lasted();
      return false;
    }
    this.quickMs += lookedMs;
    if (!this.starting && this.quickMs < this.tryAfterMs) return false;
    this.lasted();
    this.trying = true;
    return this.up(this.now - 1, ready);
  }

  /** From the least again, with nothing learned: a walk starts. */
  reset(): void {
    this.stalledAtLeast = false;
    this.tryAfterMs = TRY_AFTER_MS;
    this.trying = false;
    this.leaveItMs = this.slowMs = this.richerMs = this.comparedMs = 0;
    this.starting = true;
    this.go(this.steps);
  }

  private down(usual: number, lookedMs: number, ready: (step: number) => boolean): boolean {
    // A step up that didn't last: wait twice as long before the next, so the picture doesn't go back and forth.
    if (this.trying) this.tryAfterMs = Math.min(TRY_AFTER_MOST_MS, this.tryAfterMs * 2);
    this.trying = false;
    if (this.now >= this.steps) {
      this.quickMs = 0;
      if (!this.compareWhenSlow || usual < this.richerMs * WORTH_IT) return false;
      // Nothing to compare with yet, or it is slower here than it was with more in the picture.
      this.slowMs += lookedMs;
      if (this.slowMs < COMPARE_AFTER_MS) return false;
      this.slowMs = 0;
      this.comparedMs = usual;
      return this.up(Math.max(0, this.now - 2), ready);
    }
    this.starting = false;
    this.richerMs = usual;
    // Far too slow: take two steps at once.
    return this.go(Math.min(this.steps, this.now + (usual > SLOW_MS * 2 ? 2 : 1)));
  }

  /** Even the least was slow. Is a richer picture any slower? */
  private compare(usual: number, ready: (step: number) => boolean): boolean {
    const least = this.comparedMs;
    this.comparedMs = 0;
    this.richerMs = usual;
    if (least < usual * WORTH_IT) return this.go(this.steps);
    // A phone saving its battery, or a page busy with something else: a poorer picture would be for nothing.
    this.leaveItMs = LEAVE_IT_MS;
    return this.up(0, ready);
  }

  private up(step: number, ready: (step: number) => boolean): boolean {
    if (ready(step)) return this.go(step);
    this.wanted = step;
    return false;
  }

  private lasted(): void {
    this.trying = false;
  }

  private go(step: number): boolean {
    this.now = step;
    this.wanted = null;
    this.seen = this.spentMs = 0;
    this.settling = true;
    this.quickMs = 0;
    return true;
  }
}
