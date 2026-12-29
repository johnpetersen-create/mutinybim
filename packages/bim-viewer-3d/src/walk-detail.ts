// SPDX-License-Identifier: Apache-2.0
/** What a walk leaves out of a picture on a device that can't keep up, one step at a time. */
import { FramePace } from "./frame-pace";

export interface FrameDetail {
  /** Share of the screen's pixels each way that the scene is drawn at. Text and controls over it stay sharp. */
  readonly resolution: number;
  /** Shade where surfaces meet. */
  readonly corners: boolean;
  /** A soft glow round what is very bright. */
  readonly glow: boolean;
}

export const FULL_DETAIL: FrameDetail = { resolution: 1, corners: true, glow: true };

/** Only after the usual starting picture has sustained ten frames a second or less. */
const STALLED_DETAIL: FrameDetail = { resolution: 1 / 3, corners: false, glow: false };

/** From all of it to the least. What saves most for the least seen goes first. */
export const WALK_DETAIL: readonly FrameDetail[] = [
  FULL_DETAIL,
  { resolution: 0.8, corners: true, glow: true },
  { resolution: 0.65, corners: true, glow: false },
  { resolution: 0.5, corners: false, glow: false },
];

/** How much of the picture one walk shows now. The only place that decides it. A walk starts with the least, so its first pictures come soonest. */
export class WalkDetail {
  private readonly pace: FramePace;
  private drawnAt = 0;
  private now: FrameDetail = WALK_DETAIL.at(-1) ?? FULL_DETAIL;

  /** `built`: whether what a richer picture needs is ready. It is asked on each frame while one is wanted. */
  constructor(private readonly built: (detail: FrameDetail) => boolean = () => true, software = false) {
    // On a CPU the extra shading competes with input and the other meeting client.
    // Wait for quick frames instead of testing a larger buffer during a slowdown.
    this.pace = new FramePace(WALK_DETAIL.length - 1, !software);
  }

  /** What the picture shows now. */
  get shown(): FrameDetail {
    return this.now;
  }

  get stalled(): boolean {
    return this.pace.stalled;
  }

  /** A walk starts: from the least again. */
  begin(): void {
    this.pace.reset();
    this.drawnAt = 0;
    this.now = this.at(this.pace.step);
  }

  /**
   * Called for each frame about to be drawn. `adapts`: this is a walk,
   * and nobody asked for the best picture whatever it costs.
   */
  frame(adapts: boolean, now: number): FrameDetail {
    if (!adapts) {
      this.begin();
      this.now = FULL_DETAIL;
      return this.now;
    }
    // The time from one frame to the next holds everything: the page's own work, and a graphics card that is behind.
    if (this.drawnAt > 0) this.pace.frame(now - this.drawnAt, (step) => this.built(this.at(step)));
    this.drawnAt = now;
    this.now = this.pace.stalled ? STALLED_DETAIL : this.at(this.pace.step);
    return this.now;
  }

  /** This frame wasn't drawn, so the time to the next one says nothing. */
  rest(): void {
    this.drawnAt = 0;
  }

  private at(step: number): FrameDetail {
    return WALK_DETAIL[step] ?? FULL_DETAIL;
  }
}
