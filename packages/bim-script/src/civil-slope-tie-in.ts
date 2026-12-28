// SPDX-License-Identifier: Apache-2.0
import type { Measure } from "@permitzip/bim-units";
import { knownOptionKeys } from "./option-keys";

/** `civil.slopeTieIn`: where slopes from a graded edge meet the ground. The civil add-on answers. */

export interface CivilSlopeTieInSpec {
  /** The graded edge: a feature line with a height at every point, such as a road's edge or a pad. */
  readonly line: string;
  /** The grading surface the slopes run out to, usually existing ground. */
  readonly surface: string;
  /** Which side of the line, looking the way it runs. The outside of a pad drawn counterclockwise is on the right. */
  readonly side: "left" | "right";
  /** Cut slope as run for each 1 up: 3 is 3:1. Never assumed. */
  readonly cutSlope: number;
  /** Fill slope as run for each 1 down: 3 is 3:1. Never assumed. */
  readonly fillSlope: number;
  /** How far out to look. A slope that hasn't landed by then is listed as not reached. */
  readonly maxDistance: Measure;
  /** Also land slopes this far apart along each leg. Give it where the ground isn't one flat plane. Default: the line's own points only. */
  readonly spacing?: Measure;
  /** Draws a daylight feature line through the landing points. Default false. */
  readonly draw?: boolean;
  /** Names the drawn line. Default: the edge's name, then "daylight". */
  readonly name?: string;
  readonly level?: string;
}
/** Where slopes from an edge meet a surface. Lengths and heights are mm. */
export interface CivilSlopeTieIn {
  readonly lineId: string;
  readonly surfaceId: string;
  readonly closed: boolean;
  readonly lengthMm: number;
  readonly points: readonly {
    readonly stationMm: number;
    readonly from: { readonly x: number; readonly y: number; readonly z: number };
    readonly kind: "cut" | "fill" | "level";
    /** Null when it doesn't land, and why says which way. */
    readonly to: { readonly x: number; readonly y: number; readonly z: number } | null;
    readonly distanceMm: number | null;
    readonly why: "no_ground_here" | "not_reached" | null;
  }[];
  readonly furthestCutMm: number;
  readonly furthestFillMm: number;
  /** Every slope lands and none run into each other. */
  readonly complete: boolean;
  /** Runs of neighbouring slopes that all land, as a line through where they do. */
  readonly runs: readonly { readonly closed: boolean; readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[] }[];
  /** Daylight lines already drawn from this edge to this surface. */
  readonly drawnIds: readonly string[];
  /** Lines this call drew. More than one where slopes in between don't land. */
  readonly createdIds: readonly string[];
  readonly problems: readonly {
    readonly problem: "no_ground_here" | "not_reached" | "slopes_cross" | "line_out_of_date";
    readonly message: string;
    readonly stationsMm: readonly number[];
    readonly ids: readonly string[];
  }[];
}

/** The reply of the civil add-on's read. */
export type SlopeTieIn = Omit<CivilSlopeTieIn, "createdIds"> & { readonly lineName: string };

export const SLOPE_TIE_IN_OPTIONS = knownOptionKeys<CivilSlopeTieInSpec>({ line: true, surface: true, side: true, cutSlope: true, fillSlope: true, maxDistance: true, spacing: true, draw: true, name: true, level: true });
