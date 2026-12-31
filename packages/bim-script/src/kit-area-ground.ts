// SPDX-License-Identifier: Apache-2.0
/** `civil.areaGround` (#256): how a flat area sits on a terrain surface. */
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export interface CivilAreaGroundSpec {
  /** The flat area's id: what `civil.groundcover` returned, or any slab. */
  readonly area: string;
  /** The grading surface's id. */
  readonly surface: string;
}

/** Heights above the ground, mm. Below zero is under it. */
export interface CivilAreaFaceHeights { readonly lowestMm: number; readonly highestMm: number }

export interface CivilAreaGroundReview {
  readonly areaId: string;
  readonly surfaceId: string;
  readonly status: "covered" | "partly_covered" | "no_ground";
  /** The area in plan, less its openings, mm². */
  readonly planMm2: number;
  /** The ground found under it, in plan and measured on the slope, mm². */
  readonly ground: { readonly planMm2: number; readonly slopeMm2: number };
  /** The part with no ground under it. The first 200 pieces are listed with their outline. */
  readonly missing: { readonly planMm2: number; readonly pieceCount: number; readonly pieces: readonly (readonly { readonly x: number; readonly y: number }[])[] };
  /** Null with no ground. */
  readonly top: CivilAreaFaceHeights | null;
  readonly underside: CivilAreaFaceHeights | null;
}

const OPTIONS = knownOptionKeys<CivilAreaGroundSpec>({ area: true, surface: true });

export function areaGround(ctx: ScriptContext, spec: CivilAreaGroundSpec): CivilAreaGroundReview {
  assertKnownOptions(spec, OPTIONS, "civil.areaGround");
  if (typeof spec.area !== "string" || typeof spec.surface !== "string") throw new ScriptRunError("civil.areaGround needs area and surface, each an id.");
  return ctx.read<CivilAreaGroundReview>("civil.area_ground", { areaId: spec.area, surfaceId: spec.surface });
}
