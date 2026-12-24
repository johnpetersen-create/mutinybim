import type * as THREE from "three";

/** What a walker did in one frame, as whatever draws them reads it. */
export interface FigureStep {
  readonly seconds: number;
  /** Ground covered, metres. */
  readonly movedM: number;
  /** Radians, up is positive. */
  readonly pitch: number;
  readonly eyeHeightM: number;
  readonly crouched: boolean;
  readonly airborne: boolean;
  /** At the wheel of something: their eyes are where a seated person's are. */
  readonly seated: boolean;
  /** 0 at rest, 1 with a hand out to what they are using. */
  readonly reach: number;
}

/** A walker's body. `root` stands at its feet and looks along -Z, as the walk camera does. */
export interface Figure {
  readonly root: THREE.Object3D;
  /** Its top while standing, metres. */
  readonly topM: number;
  step(step: FigureStep): void;
  dispose(): void;
}
