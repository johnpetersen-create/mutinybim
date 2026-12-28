// SPDX-License-Identifier: Apache-2.0
import type { I } from "./interval";

/** Planar kinematics: x forward, y left, positive yaw counterclockwise. mm, radians, seconds. */
export type SteerRect = readonly [xmin: number, xmax: number, ymin: number, ymax: number];
export type WheelRates = readonly [fl: number, fr: number, rl: number, rr: number];
export interface SteerBody { readonly id: string; readonly rect: SteerRect; readonly yaw: I }
export interface SteerTwist {
  readonly duration: number;
  readonly vx: I;
  readonly vy: I;
  readonly w: I;
  readonly bodies: readonly SteerBody[];
}
export interface SteerStep { readonly duration: number }
export interface SteerInputBase {
  readonly start: { readonly x: number; readonly y: number; readonly yaw: number };
  readonly obstacles: readonly { readonly id: string; readonly rect: SteerRect }[];
  /** Maximum acceptable outer diameter of the smallest footprint turning circle in the program. */
  readonly maxTurningDiameter: number;
}
export interface RoadCrabInput extends SteerInputBase {
  readonly kind: "all-wheel";
  readonly body: SteerRect;
  readonly frontAxle: number; // distance ahead of reference
  readonly rearAxle: number; // distance behind reference
  readonly halfTrack: number;
  readonly steerLimit: number; // magnitude, radians, strictly less than pi/2
  readonly program: readonly (SteerStep & { readonly mode: "crab" | "all-wheel"; readonly speed: number; readonly front: number; readonly rear: number })[];
}
export interface RoadHingeInput extends SteerInputBase {
  readonly kind: "articulated";
  readonly frontBody: SteerRect; // hinge origin, x forward
  readonly rearBody: SteerRect; // hinge origin, x forward, usually negative extents
  readonly frontAxle: number;
  readonly rearAxle: number;
  readonly hingeLimit: number;
  readonly program: readonly (SteerStep & { readonly speed: number; readonly hinge: number })[];
}
export interface DifferentialInput extends SteerInputBase {
  readonly kind: "differential";
  readonly body: SteerRect;
  readonly wheelRadius: number;
  readonly track: number;
  readonly program: readonly (SteerStep & { readonly left: number; readonly right: number })[];
}
export interface MecanumInput extends SteerInputBase {
  readonly kind: "mecanum";
  readonly body: SteerRect;
  readonly wheelRadius: number;
  readonly halfLength: number;
  readonly halfWidth: number;
  readonly wheelLimit: WheelRates;
  readonly program: readonly (SteerStep & ({ readonly wheels: WheelRates } | { readonly command: { readonly vx: number; readonly vy: number; readonly w: number } }))[];
}
export type VehicleSteerInput = RoadCrabInput | RoadHingeInput | DifferentialInput | MecanumInput;
export type SteerStop = "invalid-input" | "steer-stop" | "hinge-stop" | "hinge-transition" | "wheel-saturation" | "incompatible-wheels" | "kinematics-unresolved";
export type SteerGate =
  | { readonly kind: "steering" | "hinge" | "wheels"; readonly status: "met" | "short"; readonly value: I; readonly limit: number; readonly component: string }
  | { readonly kind: "steering" | "hinge" | "wheels"; readonly status: "not proven" };
export interface SteerDerivation {
  readonly twists: readonly SteerTwist[];
  /** One per evaluated segment for applicable requirements, including a failed segment at the stop. */
  readonly gates: readonly { readonly segment: number; readonly gate: SteerGate }[];
  /** One per valid segment. Null for a segment without nonzero yaw. Diameter of reference orbit. */
  readonly diameter: readonly (I | null)[];
  /** Absolute difference of steady front/rear axle orbit radii, null if not applicable. */
  readonly offtrack?: readonly (I | null)[];
  readonly stop: SteerStop | null;
}
export interface SteerCell { readonly segment: number; readonly from: number; readonly to: number; readonly state: "clear" }
export interface SteerContact { readonly segment: number; readonly at: number; readonly body: string; readonly obstacle: string }
export interface SweepProof {
  readonly cells: readonly SteerCell[];
  readonly contact: SteerContact | null;
  readonly stop: "sweep-unresolved" | "sweep-budget" | "contact" | null;
}
