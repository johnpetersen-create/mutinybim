// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { walkNameSchema } from "./words";
import type { RunPoint } from "../routing/types";

/** A thrown sphere, a horizontal opening and an optional vertical rebound surface.
 * Board direction points from the opening toward the surface, counterclockwise from east. */
export const walkThrowSchema = z.object({
  target: walkNameSchema,
  loftDeg: z.number().min(0).max(65).optional(),
  returnSeconds: z.number().min(1).max(8).optional(),
  radiusMm: z.number().min(25).max(500),
  releaseMm: z.number().min(250).max(3000),
  speedMmPerSec: z.number().min(500).max(12000),
  heightMm: z.number().min(300).max(6000),
  openingMm: z.number().min(30).max(2000),
  edgeMm: z.number().min(2).max(100).default(10),
  bounce: z.number().min(0).max(0.9).default(0.7),
  handling: z.object({
    passSpeedMmPerSec: z.number().min(2000).max(12000),
    reachMm: z.number().min(200).max(1100),
    pushMmPerSec: z.number().min(1000).max(6500),
    replySeconds: z.number().min(0.2).max(4).optional(),
    follow: z.array(z.object({
      seconds: z.number().min(0).max(1),
      aheadMm: z.number().min(80).max(900),
      belowMm: z.number().min(-400).max(1000),
      sideMm: z.number().min(-500).max(500),
    }).strict()).min(2).max(12).refine(points => points.every((p, i) => !i || (points[i - 1]?.seconds ?? Infinity) < p.seconds),
      "Hand motion times must increase").optional(),
  }).strict().optional(),
  board: z.object({
    directionDeg: z.number().min(-360).max(360),
    distanceMm: z.number().min(50).max(5000),
    widthMm: z.number().min(100).max(5000),
    bottomMm: z.number().min(0).max(6000),
    topMm: z.number().min(0).max(8000),
  }).strict().optional(),
}).strict().refine(s => s.radiusMm < s.openingMm && s.radiusMm < s.releaseMm &&
  (!s.board || (s.board.topMm > s.board.bottomMm && s.board.distanceMm > s.openingMm + 2 * s.edgeMm)),
"Check release, clear radius and board dimensions");
export type WalkThrow = z.output<typeof walkThrowSchema>;

/** Positions are sphere centers in model coordinates. The opening is measured to its inside edge. */
export interface FlightSample {
  readonly center: RunPoint;
  /** Orientation in model axes, quaternion [x,y,z,w] relative to release. */
  readonly spin: readonly [number, number, number, number];
  readonly through: boolean;
  readonly settled: boolean;
}

// Limit displacement to less than half a radius, even with a small ball and a fast impact.
// All clients advance whole substeps from launch, independent of the display frame rate.
const GRAVITY = 9810;
// Effective court coefficients for the walk, independent of the display cadence.
const SLIDING = 0.45;
const ROLLING = 0.055;
const MIN_REBOUND = 250;
const RAD = Math.PI / 180;
const PASS_LIFT_DEG = 16;

/** Aim a return at the receiver's chest at release. Beyond the level-ground
 * range, use the maximum-range arc and let the ball fall short. */
export function returnPassPitch(distanceMm: number, speedMmPerSec: number): number {
  const ratio = distanceMm * GRAVITY / speedMmPerSec ** 2;
  return Math.asin(Math.min(1, ratio)) / (2 * RAD) - PASS_LIFT_DEG;
}

export type Release = "Throw" | "Pass" | "Dribble";

/** The same gesture bands drive the prompt and the round runner. */
export function releaseFor(spec: WalkThrow, pitch: number): Release {
  if (!spec.handling || pitch > 3) return "Throw";
  return pitch < -18 ? "Dribble" : "Pass";
}

export class WalkFlight {
  private x: number;
  private y: number;
  private z: number;
  private vx: number;
  private vy: number;
  private vz: number;
  private readonly stepSeconds: number;
  private steps = 0;
  private contacts = 0;
  private rolling = false;
  private readonly spin: [number, number, number, number] = [0, 0, 0, 1];
  // Surface speed at the bottom due to spin alone, with the sign of forward roll.
  private rollX = 0;
  private rollY = 0;
  private scored = false;
  private done = false;
  private readonly nx: number;
  private readonly ny: number;

  constructor(private readonly spec: WalkThrow, private readonly target: RunPoint, private readonly feet: RunPoint,
    headingDeg: number, pitchDeg: number, readonly release: Release = "Throw") {
    const aim = headingDeg * RAD;
    const pitch = Math.min(90, pitchDeg + (spec.loftDeg ?? 0)) * RAD;
    const horizontal = spec.speedMmPerSec * Math.cos(pitch);
    this.x = feet.x;
    this.y = feet.y;
    this.z = feet.z + spec.releaseMm;
    this.vx = horizontal * Math.cos(aim);
    this.vy = horizontal * Math.sin(aim);
    this.vz = spec.speedMmPerSec * Math.sin(pitch);
    const h = spec.handling;
    if (h && release !== "Throw") {
      this.z = feet.z + 1200;
      const angle = (pitchDeg + PASS_LIFT_DEG) * RAD;
      const pass = release === "Pass";
      const speed = pass ? h.passSpeedMmPerSec * Math.cos(angle) : 1400;
      this.vx = speed * Math.cos(aim);
      this.vy = speed * Math.sin(aim);
      this.vz = pass ? h.passSpeedMmPerSec * Math.sin(angle) : -h.pushMmPerSec;
    }
    // A modest backspin on release. A downward push imparts no initial spin.
    const speed = Math.hypot(this.vx, this.vy);
    const back = release === "Dribble" ? 0 : Math.min(0.2, 4 * Math.PI * spec.radiusMm / Math.max(1, speed));
    this.rollX = -back * this.vx;
    this.rollY = -back * this.vy;
    this.stepSeconds = 1 / Math.max(240, 60 * Math.ceil(32000 / (60 * spec.radiusMm)));
    this.nx = Math.cos((spec.board?.directionDeg ?? 0) * RAD);
    this.ny = Math.sin((spec.board?.directionDeg ?? 0) * RAD);
  }

  /** Elapsed seconds since release. Sample in increasing order. */
  at(seconds: number, caught?: (x: number, y: number, z: number, seconds: number) => boolean): FlightSample {
    const n = Math.floor(Math.min(seconds, 8) / this.stepSeconds + 1e-8);
    while (!this.done && this.steps < n) {
      this.advance();
      this.steps++;
      // Test the swept path at physics cadence, including the rising half of a bounce.
      if (caught && (this.release === "Pass" ? this.contacts === 0 :
        this.release === "Dribble" && this.contacts === 1 && this.vz > 0) && caught(this.x, this.y, this.z, this.steps * this.stepSeconds)) break;
    }
    if (seconds >= 8) this.done = true;
    return { spin: [...this.spin], center: { x: this.x, y: this.y, z: this.z }, through: this.scored, settled: this.done };
  }

  private reflect(dx: number, dy: number, dz: number, distance: number): void {
    const length = Math.hypot(dx, dy, dz);
    if (length >= distance || length < 1e-8) return;
    const x = dx / length, y = dy / length, z = dz / length;
    this.x += x * (distance - length);
    this.y += y * (distance - length);
    this.z += z * (distance - length);
    const impulse = Math.min(0, x * this.vx + y * this.vy + z * this.vz) * 1.68;
    this.vx -= impulse * x;
    this.vy -= impulse * y;
    this.vz -= impulse * z;
  }

  /** A thin spherical shell has I = 2mr²/3. A tangential impulse changes the
   * surface speed by 1.5 times its change to translation. Stop at zero slip. */
  private traction(normalDelta: number): boolean {
    const x = this.vx - this.rollX, y = this.vy - this.rollY;
    const slip = Math.hypot(x, y);
    if (slip < 1e-8) return false;
    const fraction = Math.min(1 / 2.5, SLIDING * normalDelta / slip);
    this.vx -= x * fraction;
    this.vy -= y * fraction;
    this.rollX += 1.5 * x * fraction;
    this.rollY += 1.5 * y * fraction;
    return fraction < 1 / 2.5;
  }

  private advance(): void {
    const { radiusMm: radius, heightMm, openingMm, edgeMm, board, bounce } = this.spec;
    const dt = this.stepSeconds;
    // Integrate world-axis angular velocity at the same fixed cadence as collisions.
    const speedAtRim = Math.hypot(this.rollX, this.rollY);
    if (speedAtRim > 0) {
      const half = speedAtRim * dt / (2 * radius);
      const k = Math.sin(half) / speedAtRim;
      const a = -this.rollY * k, b = this.rollX * k, c = Math.cos(half);
      const [x, y, z, w] = this.spin;
      this.spin[0] = c * x + a * w + b * z;
      this.spin[1] = c * y + b * w - a * z;
      this.spin[2] = c * z + a * y - b * x;
      this.spin[3] = c * w - a * x - b * y;
    }
    if (this.rolling) {
      // Continue slipping under gravity until pure rolling, then coast to rest.
      const slip = this.traction(GRAVITY * dt);
      const speed = Math.hypot(this.vx, this.vy);
      const next = slip ? speed : Math.max(0, speed - ROLLING * GRAVITY * dt);
      const scale = speed ? next / speed : 0;
      this.x += this.vx * dt * (1 + scale) / 2;
      this.y += this.vy * dt * (1 + scale) / 2;
      this.vx *= scale;
      this.vy *= scale;
      if (!slip) {
        this.rollX = this.vx;
        this.rollY = this.vy;
        this.done = next === 0;
      }
      return;
    }
    const plane = this.target.z + heightMm;
    const before = this.z;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.z += (this.vz - GRAVITY * dt / 2) * dt;
    this.vz -= GRAVITY * dt;
    const dx = this.x - this.target.x, dy = this.y - this.target.y;
    if (board) {
      const normal = dx * this.nx + dy * this.ny - board.distanceMm;
      const across = dy * this.nx - dx * this.ny;
      const side = across - Math.max(-board.widthMm / 2, Math.min(board.widthMm / 2, across));
      const above = this.z - this.target.z;
      this.reflect(normal * this.nx - side * this.ny, normal * this.ny + side * this.nx,
        above - Math.max(board.bottomMm, Math.min(board.topMm, above)), radius);
    }
    const x = this.x - this.target.x, y = this.y - this.target.y;
    const distance = Math.hypot(x, y);
    const ring = openingMm + edgeMm;
    if (distance > 0 && Math.abs(this.z - plane) < radius + edgeMm) {
      this.reflect(x * (1 - ring / distance), y * (1 - ring / distance), this.z - plane, radius + edgeMm);
    }
    if (!this.scored && before > plane && this.z <= plane && this.vz < 0 &&
        Math.hypot(this.x - this.target.x, this.y - this.target.y) + radius <= openingMm) this.scored = true;
    if (this.z <= this.feet.z + radius) {
      this.contacts++;
      this.z = this.feet.z + radius;
      const rebound = -this.vz * bounce;
      this.rolling = rebound < MIN_REBOUND;
      const outgoing = this.rolling ? 0 : rebound;
      this.traction(outgoing - this.vz);
      this.vz = outgoing;
    }
  }
}
