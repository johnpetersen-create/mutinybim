import type { RunPoint } from "../routing/types";
import { walkDistanceMm } from "./place";

/** How near a chaser comes, and how long it looks about, when it doesn't say. */
export const DEFAULT_WALK_CHASE_NEAR_MM = 600;
export const DEFAULT_WALK_LOOK_SECONDS = 4;
/** How far apart the points of its way back are, and how many it keeps. */
const CRUMB_MM = 1000;
export const WALK_CHASE_MAX_CRUMBS = 64;
const THERE_MM = 1;

const whole = ({ x, y, z }: RunPoint): RunPoint => ({ x: Math.round(x), y: Math.round(y), z: Math.round(z) });

/** What a chaser does now: go somewhere, stopping short of it, or look about where it stands. */
export type WalkChaseStep = { readonly to: RunPoint; readonly shortMm: number } | { readonly look: true };

/** A chaser's mind as plain data, to save, send and take up again. */
export interface WalkChaserState {
  /** Whom it is after, where it last saw them, and the second of the game it began to look about there. */
  readonly after: { readonly who: string; readonly at: RunPoint; readonly since?: number } | null;
  /** The way it came, from where it left its round. */
  readonly crumbs: readonly RunPoint[];
  readonly back: boolean;
}

/**
 * One chaser's mind: who it is after, where it last saw them, and its way
 * back. It goes straight at whoever it sees, which nothing stands in the way
 * of, or they wouldn't be seen. When it loses them it goes to where it last
 * saw them, looks about, and walks back the way it came to where it left its
 * round, cutting the corners it can see past.
 */
export class WalkChaser {
  private after: { readonly who: string; at: RunPoint; since?: number } | null = null;
  private readonly crumbs: RunPoint[] = [];
  private back = false;

  constructor(private readonly nearMm: number, private readonly lookSeconds: number) {}

  /** Who it is after, while it sees them or still looks for them. */
  chasing(): string | null {
    return this.after?.who ?? null;
  }

  /** What it has in mind now, as a copy in whole millimetres. Nothing in it counts up while time passes. */
  state(): WalkChaserState {
    return { after: this.after && { ...this.after, at: whole(this.after.at) }, crumbs: this.crumbs.map(whole), back: this.back };
  }

  /** Go on from what another chaser had in mind. */
  resume({ after, crumbs, back }: WalkChaserState): void {
    this.after = after && { ...after };
    this.crumbs.splice(0, this.crumbs.length, ...crumbs);
    this.back = back;
  }

  /** It was put somewhere else, or left the game: it is after nobody and has no way back. */
  forget(): void {
    this.after = null;
    this.crumbs.length = 0;
    this.back = false;
  }

  /** It can't get to where it last saw them: it looks about from here. */
  stuck(at: RunPoint): void {
    if (this.after) this.after.at = at;
  }

  /** `now`: the second of the game. `clear`: whether it can walk straight from one point to another. `seen`: everyone it may chase and sees now. Null: nothing to chase, so it goes on with its round. */
  next(at: RunPoint, seen: readonly { readonly id: string; readonly at: RunPoint }[], clear: (from: RunPoint, to: RunPoint) => boolean, now: number): WalkChaseStep | null {
    let target = seen.find((s) => s.id === this.after?.who);
    for (const s of target ? [] : seen) if (!target || walkDistanceMm(at, s.at) < walkDistanceMm(at, target.at)) target = s;
    if (target) {
      this.after = { who: target.id, at: target.at };
      this.back = false;
      this.drop(at);
      return { to: target.at, shortMm: this.nearMm };
    }
    if (this.after) {
      if (walkDistanceMm(at, this.after.at) > THERE_MM) {
        this.drop(at);
        return { to: this.after.at, shortMm: 0 };
      }
      this.after.since ??= now;
      if (now - this.after.since < this.lookSeconds) return { look: true };
      this.after = null;
    }
    return this.homeward(at, clear);
  }

  private drop(at: RunPoint): void {
    const last = this.crumbs[this.crumbs.length - 1];
    if (last && walkDistanceMm(last, at) < CRUMB_MM) return;
    // Too long a chase to keep it all: every other point still shows the way, and the first is where it left.
    if (this.crumbs.length >= WALK_CHASE_MAX_CRUMBS) this.crumbs.splice(0, this.crumbs.length, ...this.crumbs.filter((_, i) => i % 2 === 0));
    this.crumbs.push(at);
  }

  private homeward(at: RunPoint, clear: (from: RunPoint, to: RunPoint) => boolean): WalkChaseStep | null {
    const next = this.crumbs[this.crumbs.length - 1];
    if (!next) return null;
    if (this.back && walkDistanceMm(at, next) > THERE_MM) return { to: next, shortMm: 0 };
    if (this.back) this.crumbs.pop();
    this.back = true;
    // The farthest back it can walk straight to from here.
    const first = this.crumbs.findIndex((crumb) => clear(at, crumb));
    if (first >= 0) this.crumbs.length = first + 1;
    const to = this.crumbs[this.crumbs.length - 1];
    if (to) return { to, shortMm: 0 };
    this.back = false;
    return null;
  }
}
