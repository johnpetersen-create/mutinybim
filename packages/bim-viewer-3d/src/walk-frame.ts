// SPDX-License-Identifier: Apache-2.0
/** What a walk spends on a frame, so that it keeps up with whoever walks. */

/** As many pixels as a 1080p screen. A sharper or larger screen shows the same picture scaled up. */
const PIXELS = 1920 * 1080;
/** A software renderer shades every sample on the CPU. The first step draws a quarter of these pixels. */
const SOFTWARE_PIXELS = 512 * 288;

/** The pixel ratio to draw a walk at in a view this large, CSS pixels. Never more than `ratio`. */
export function walkPixelRatio(ratio: number, width: number, height: number, software = false): number {
  return Math.min(ratio, Math.sqrt((software ? SOFTWARE_PIXELS : PIXELS) / Math.max(1, width * height)));
}

/** Keep a pixel on each axis. A fixed 0.5 minimum would cancel every detail step on a 4K walk. */
export function bufferRatio(ratio: number, width: number, height: number, walking = false): number {
  const minimum = walking ? 1 / Math.max(1, Math.min(width, height)) : 0.5;
  return Math.max(minimum, ratio);
}

/** Shadows that follow what moves are drawn again no more often than this: every other frame at 60 Hz. */
const REDRAW_S = 0.03;
/** The far shadow maps hold the most and show the least, so they are drawn again this many times less often. */
const FAR_EVERY = 4;
const NEAR_MAPS = 2;

/** When to draw the sun's shadows again as things move. A frame costs the same however many moved. */
export class ShadowPace {
  private since = Infinity;
  private due = false;
  private farDue = false;
  private draws = 0;

  /** How many shadow maps to draw again now, the nearest first. 0 for none. */
  step(seconds: number, moved: boolean): number {
    this.since += seconds;
    if (moved) this.due = this.farDue = true;
    // The far ones catch up once everything has stopped.
    if (!(this.due || this.farDue) || this.since < REDRAW_S) return 0;
    this.since = 0;
    this.draws++;
    const far = this.farDue && this.draws % FAR_EVERY === 0;
    if (far) this.farDue = false;
    if (!this.due && !far) return 0;
    this.due = false;
    return far ? Infinity : NEAR_MAPS;
  }
}
