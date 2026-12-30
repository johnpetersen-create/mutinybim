// SPDX-License-Identifier: Apache-2.0
/** `civil.pathReview` (#219): a network of walks against the ground, its paving and the project's own limits. */
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { PlanPoint } from "./kit-building";

export interface CivilPathSpec {
  /** A name the answer uses: "P1". */
  readonly id: string;
  /** The walk's middle line, in order. */
  readonly line: readonly PlanPoint[];
  readonly width: Measure;
}
export interface CivilPathLimits {
  /** Steepest along the walk, percent. */
  readonly runningPct?: number;
  /** Steepest across it, percent. */
  readonly crossPct?: number;
  /** Narrowest. */
  readonly width?: Measure;
  /** Where the limits come from, with its edition. It is printed back, not looked up. */
  readonly source: string;
}
export interface CivilPathReviewSpec {
  /** The grading surface to measure against. */
  readonly surface: string;
  readonly paths: readonly CivilPathSpec[];
  /** Slabs that pave the walks. Left out, paving isn't checked. */
  readonly paving?: readonly string[];
  /** Left out, slopes are measured and nothing is judged. */
  readonly limits?: CivilPathLimits;
}
export type CivilPathPoint = { readonly x: number; readonly y: number };
export interface CivilPathSlope { readonly pct: number; readonly at: CivilPathPoint }
/** One straight length of a walk. */
export interface CivilPathLeg {
  readonly path: string;
  readonly leg: number;
  readonly lengthMm: number;
  /** Steepest along it, over its whole width. Null with no surface. */
  readonly running: CivilPathSlope | null;
  /** Steepest across it. */
  readonly cross: CivilPathSlope | null;
  readonly noSurfaceMm2: number;
  /** Null when no paving was named. */
  readonly notPavedMm2: number | null;
  /** `unknown`: nothing found over a limit, but part of it has no surface to measure. */
  readonly status: "within_limits" | "over_a_limit" | "unknown" | "no_limits";
  readonly problems: readonly ("too_steep_along" | "too_steep_across" | "too_narrow" | "no_surface" | "not_paved")[];
}
export interface CivilPathReview {
  readonly surfaceId: string;
  readonly limits: { readonly runningPct?: number; readonly crossPct?: number; readonly widthMm?: number; readonly source: string } | null;
  readonly legs: readonly CivilPathLeg[];
  /** Both ends of each walk. An empty `joins` is a loose end. */
  readonly ends: readonly { readonly path: string; readonly end: "start" | "finish"; readonly at: CivilPathPoint; readonly joins: readonly string[] }[];
  /** Where two walks cross and neither ends. */
  readonly crossings: readonly { readonly paths: readonly [string, string]; readonly at: CivilPathPoint }[];
  /** Walks reachable from one another. More than one group means the network is in parts. */
  readonly groups: readonly (readonly string[])[];
  /** Each slab's area less its openings, and that area times its thickness. */
  readonly paving: readonly { readonly id: string; readonly areaMm2: number; readonly thicknessMm: number; readonly volumeMm3: number }[];
  /** Paving slabs that lie over one another. */
  readonly pavingOverlaps: readonly { readonly ids: readonly [string, string]; readonly areaMm2: number }[];
  readonly note: string;
}

const HELPER = "civil.pathReview";
const OPTIONS = knownOptionKeys<CivilPathReviewSpec>({ surface: true, paths: true, paving: true, limits: true });
const PATH_OPTIONS = knownOptionKeys<CivilPathSpec>({ id: true, line: true, width: true });
const LIMIT_OPTIONS = knownOptionKeys<CivilPathLimits>({ runningPct: true, crossPct: true, width: true, source: true });

function lengthMm(value: Measure, what: string): number {
  const mm = value?.kind === "length" ? measureIn(value, "mm") : Number.NaN;
  if (!Number.isFinite(mm)) throw new ScriptRunError(`${HELPER}: ${what} needs a length such as units.ft(5).`);
  return mm;
}
const percent = (value: number, what: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new ScriptRunError(`${HELPER}: ${what} is a percent, 0 or more.`);
  return value;
};

export function pathReview(ctx: ScriptContext, spec: CivilPathReviewSpec): CivilPathReview {
  assertKnownOptions(spec, OPTIONS, HELPER);
  if (!isReadonlyArray(spec.paths) || !spec.paths.length) throw new ScriptRunError(`${HELPER} needs paths: one or more walks, each with id, line and width.`);
  const { limits } = spec;
  if (limits !== undefined) {
    if (!limits || typeof limits !== "object") throw new ScriptRunError(`${HELPER}: limits need a source and at least one limit.`);
    assertKnownOptions(limits, LIMIT_OPTIONS, `${HELPER} limits`);
    if (typeof limits.source !== "string" || !limits.source.trim()) throw new ScriptRunError(`${HELPER}: limits need a source, such as the project's own brief or a standard and its edition.`);
    if (limits.runningPct === undefined && limits.crossPct === undefined && !limits.width) throw new ScriptRunError(`${HELPER}: limits need runningPct, crossPct or width. Leave limits out to only measure.`);
  }
  return ctx.read<CivilPathReview>("civil.path_review", {
    surfaceId: spec.surface,
    paths: spec.paths.map((p) => {
      if (!p || typeof p !== "object") throw new ScriptRunError(`${HELPER}: give each walk an id, line and width.`);
      assertKnownOptions(p, PATH_OPTIONS, `${HELPER} path`);
      if (!isReadonlyArray(p.line) || p.line.length < 2) throw new ScriptRunError(`${HELPER}: path "${p.id}" needs two or more points.`);
      return { id: p.id, line: p.line.map((q) => ({ x: lengthMm(q?.x, `path "${p.id}" x`), y: lengthMm(q?.y, `path "${p.id}" y`) })), widthMm: lengthMm(p.width, `path "${p.id}" width`) };
    }),
    ...(spec.paving !== undefined ? { pavingIds: spec.paving } : {}),
    ...(limits ? { limits: { source: limits.source, ...(limits.runningPct !== undefined ? { runningPct: percent(limits.runningPct, "limits.runningPct") } : {}), ...(limits.crossPct !== undefined ? { crossPct: percent(limits.crossPct, "limits.crossPct") } : {}), ...(limits.width !== undefined ? { widthMm: lengthMm(limits.width, "limits.width") } : {}) } } : {}),
  });
}
