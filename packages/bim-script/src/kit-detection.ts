// SPDX-License-Identifier: Apache-2.0
/** `fireAlarm.detection` (#228): smoke and carbon monoxide devices by space, against the requirements a script states. */
import { spaceLabel } from "@permitzip/bim-kernel/spaces";
import { elementsOfKind, type ModelState } from "@permitzip/bim-kernel";
import { detectionReview, type DetectionRequirement } from "@permitzip/bim-pack-electrical";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

export type DetectionSense = "smoke" | "co";

export interface DetectionRequirementSpec {
  /** The space: its id, number or name. */
  readonly space: string;
  readonly senses: readonly DetectionSense[];
  /** How many devices for each sense. Default 1. */
  readonly count?: number;
  /** Where the requirement comes from, with its edition. */
  readonly source: string;
  /** How far below the ceiling the device may be, to its placement point. */
  readonly belowCeiling?: { readonly min?: Measure; readonly max?: Measure };
  /** Least distance from the edge of the space, for a device that isn't on a wall. */
  readonly fromWall?: Measure;
}
export interface DetectionSpec {
  /** Left out: only the inventory. */
  readonly requirements?: readonly DetectionRequirementSpec[];
}

export interface DetectionDeviceRow {
  readonly id: string;
  readonly mark: string;
  readonly senses: readonly DetectionSense[];
  readonly listing: string | null;
  readonly onWall: boolean;
  readonly belowCeilingMm: number | null;
  readonly ceilingSloped: boolean;
  readonly fromWallMm: number | null;
}
export interface DetectionAnswerRow {
  readonly spaceId: string;
  readonly space: string;
  readonly sense: DetectionSense;
  readonly source: string;
  readonly needed: number;
  readonly status: "as_stated" | "not_as_stated" | "unknown";
  readonly meets: readonly string[];
  readonly others: readonly {
    readonly id: string;
    readonly mark: string;
    readonly problems: readonly ("too_close_to_ceiling" | "too_far_below_ceiling" | "too_close_to_wall" | "listing_not_stated" | "no_ceiling_over_it" | "sloped_ceiling" | "no_single_outline")[];
  }[];
}
export interface DetectionResult {
  readonly note: string;
  readonly spaces: readonly { readonly spaceId: string; readonly space: string; readonly devices: readonly DetectionDeviceRow[] }[];
  readonly outsideAnySpace: readonly DetectionDeviceRow[];
  readonly planned: readonly string[];
  readonly demolished: readonly string[];
  readonly requirements: readonly DetectionAnswerRow[];
  readonly spacesWithNoRequirement: readonly string[];
}

const HELPER = "fireAlarm.detection";
const KINDS = ["ceiling", "level", "part", "part_type", "room", "space"] as const;
const OPTIONS = knownOptionKeys<DetectionSpec>({ requirements: true });
const REQUIREMENT = knownOptionKeys<DetectionRequirementSpec>({ space: true, senses: true, count: true, source: true, belowCeiling: true, fromWall: true });
const BELOW = knownOptionKeys<NonNullable<DetectionRequirementSpec["belowCeiling"]>>({ min: true, max: true });
const fail = (message: string): never => { throw new ScriptRunError(`${HELPER}: ${message}`); };

function spaceId(model: ModelState, key: string): string {
  if (typeof key !== "string" || !key.trim()) return fail("each requirement names a space.");
  if (model.elements[key]?.kind === "space") return key;
  const word = key.trim().toLowerCase();
  const hits = elementsOfKind(model.elements, "space").filter((s) => [s.number, s.name, spaceLabel(s)].some((v) => v.trim().toLowerCase() === word));
  if (hits.length > 1) return fail(`more than one space is called "${key}". Give its id.`);
  return hits[0]?.id ?? fail(`there's no space "${key}" in this model.`);
}

function requirement(model: ModelState, r: DetectionRequirementSpec): DetectionRequirement {
  assertKnownOptions(r, REQUIREMENT, HELPER);
  if (r.belowCeiling) assertKnownOptions(r.belowCeiling, BELOW, HELPER);
  const id = spaceId(model, r.space);
  if (!Array.isArray(r.senses) || !r.senses.length || r.senses.some((s) => s !== "smoke" && s !== "co")) fail(`senses for "${r.space}" is a list of "smoke", "co" or both.`);
  if (typeof r.source !== "string" || !r.source.trim()) fail(`say where the requirement for "${r.space}" comes from, in source.`);
  if (r.count !== undefined && (!Number.isInteger(r.count) || r.count < 1)) fail(`count for "${r.space}" is a whole number, 1 or more.`);
  const size = (v: Measure | undefined, what: string): number | undefined => {
    if (v === undefined) return undefined;
    const mm = measureIn(v, "mm");
    return Number.isFinite(mm) && mm >= 0 ? mm : fail(`${what} for "${r.space}" can't be negative.`);
  };
  const min = size(r.belowCeiling?.min, "belowCeiling.min"), max = size(r.belowCeiling?.max, "belowCeiling.max"), wall = size(r.fromWall, "fromWall");
  if (min !== undefined && max !== undefined && min > max) fail(`belowCeiling.min is more than belowCeiling.max for "${r.space}".`);
  return {
    spaceId: id, senses: r.senses, source: r.source.trim(), ...(r.count !== undefined ? { count: r.count } : {}),
    ...(min !== undefined ? { belowCeilingMinMm: min } : {}), ...(max !== undefined ? { belowCeilingMaxMm: max } : {}), ...(wall !== undefined ? { fromWallMinMm: wall } : {}),
  };
}

export function readDetection(ctx: ScriptContext, spec: DetectionSpec): DetectionResult {
  assertKnownOptions(spec, OPTIONS, HELPER);
  const slice = sliceOf(ctx);
  const missing = slice ? KINDS.filter((k) => !sliceHoldsAll(slice, k)) : [];
  if (missing.length) fail(`needs every ${missing.join(", ")}. Add them to reads.kinds, or set reads: { all: true }.`);
  return onWorking(ctx, HELPER, (model) => detectionReview(model.elements, (spec.requirements ?? []).map((r) => requirement(model, r))));
}
