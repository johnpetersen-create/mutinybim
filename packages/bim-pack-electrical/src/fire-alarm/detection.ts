// SPDX-License-Identifier: Apache-2.0
import { ceilingsAt, distanceToOutline, elementsOfKind, isLiveElement, isPlaced, livePartType, paramValue, pushTo, type BimElement, type PartInstance, type Space } from "@permitzip/bim-kernel";
import { spaceLabel, spaceOf, spaceOutlines } from "@permitzip/bim-kernel/spaces";
import { FIRE_ALARM_LISTING_PARAM, FIRE_ALARM_SENSES_PARAM, fireAlarmRoleOf } from "./model";

/**
 * Smoke and carbon monoxide devices by space, and a check of them against what the project says each space needs (#228).
 *
 * No code rule is held here. Which spaces need a device, how many, and how it must be mounted come from the caller, each
 * with a source. Without one, a space is listed with what stands in it and no verdict. A pass means the model agrees with
 * the requirement as stated. It isn't a coverage, spacing, audibility or code finding.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const DETECTION_SENSES = ["smoke", "co"] as const;
export type DetectionSense = (typeof DETECTION_SENSES)[number];

export interface DetectionDevice {
  readonly id: string;
  readonly mark: string;
  readonly senses: readonly DetectionSense[];
  /** The listing its type or part states, as written. Not looked up. */
  readonly listing: string | null;
  readonly onWall: boolean;
  /** Straight up from its placement point to the lowest ceiling over it. Null with no ceiling over it. */
  readonly belowCeilingMm: number | null;
  readonly ceilingSloped: boolean;
  /** In plan, from its placement point to the nearest edge of the space. Null when the space has no single outline. */
  readonly fromWallMm: number | null;
}

export interface SpaceDetection {
  readonly spaceId: string;
  readonly space: string;
  readonly devices: readonly DetectionDevice[];
}

export interface DetectionRequirement {
  readonly spaceId: string;
  /** Devices that sense each of these. One combination device answers for both. */
  readonly senses: readonly DetectionSense[];
  /** How many for each sense. Default 1. */
  readonly count?: number;
  /** Where the requirement comes from. */
  readonly source: string;
  readonly belowCeilingMinMm?: number;
  readonly belowCeilingMaxMm?: number;
  /** For devices that aren't on a wall. */
  readonly fromWallMinMm?: number;
}

export type DetectionProblem = "too_close_to_ceiling" | "too_far_below_ceiling" | "too_close_to_wall" | "listing_not_stated" | "no_ceiling_over_it" | "sloped_ceiling" | "no_single_outline";
export interface DetectionAnswer {
  readonly spaceId: string;
  readonly space: string;
  readonly sense: DetectionSense;
  readonly source: string;
  readonly needed: number;
  /** `unknown`: something the requirement depends on isn't in the model. */
  readonly status: "as_stated" | "not_as_stated" | "unknown";
  /** Devices that meet all of it. */
  readonly meets: readonly string[];
  readonly others: readonly { readonly id: string; readonly mark: string; readonly problems: readonly DetectionProblem[] }[];
}

export interface DetectionReview {
  readonly note: string;
  readonly spaces: readonly SpaceDetection[];
  readonly outsideAnySpace: readonly DetectionDevice[];
  /** In the model with no place in plan yet. */
  readonly planned: readonly string[];
  /** Taken down in some phase. They count for nothing here. */
  readonly demolished: readonly string[];
  readonly requirements: readonly DetectionAnswer[];
  /** Spaces nobody stated a requirement for. Not a finding: it says the question wasn't asked. */
  readonly spacesWithNoRequirement: readonly string[];
}

export const DETECTION_NOTE =
  "Smoke and carbon monoxide devices by space, compared only with the requirements given. No code rule, spacing, coverage, door swing, beam pocket or airflow is checked, and a stated listing isn't looked up. Circuits are separate: see the fire-alarm-connectivity check.";

/** What fails, and what can't be told. The rest of the problems. */
const FAILS: ReadonlySet<DetectionProblem> = new Set(["too_close_to_ceiling", "too_far_below_ceiling", "too_close_to_wall"]);
const TOLERANCE_MM = 1;

const stated = (elements: Elements, part: PartInstance, param: string): string | null => {
  const type = livePartType(elements, part);
  const v = type ? paramValue(type.definition, part.values, param) : undefined;
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

/** What a device senses: what it states, or what its role means. Empty for anything else. */
export function detectionSenses(elements: Elements, part: PartInstance): readonly DetectionSense[] {
  const words = stated(elements, part, FIRE_ALARM_SENSES_PARAM)?.toLowerCase().split(/[\s,;/]+/);
  if (words) return DETECTION_SENSES.filter((s) => words.includes(s));
  const role = fireAlarmRoleOf(elements, part);
  return role === "smoke_detector" ? ["smoke"] : role === "co_detector" ? ["co"] : [];
}

function deviceIn(elements: Elements, part: PartInstance, senses: readonly DetectionSense[], space: Space | null): DetectionDevice {
  const ceiling = ceilingsAt(elements, part.levelId, part.position).find((c) => c.heightMm >= part.offsetMm - TOLERANCE_MM);
  const outlines = space ? spaceOutlines(elements, space) : [];
  return {
    id: part.id, mark: part.mark.trim() || part.id, senses, listing: stated(elements, part, FIRE_ALARM_LISTING_PARAM), onWall: part.host?.kind === "wall_face" || part.host?.kind === "linked_wall_face",
    belowCeilingMm: ceiling ? Math.max(0, Math.round(ceiling.heightMm - part.offsetMm)) : null, ceilingSloped: Boolean(ceiling?.slope),
    fromWallMm: outlines.length === 1 && outlines[0] ? Math.round(distanceToOutline(part.position, outlines[0])) : null,
  };
}

function problemsOf(d: DetectionDevice, r: DetectionRequirement): DetectionProblem[] {
  const out: DetectionProblem[] = [];
  if (!d.listing) out.push("listing_not_stated");
  const { belowCeilingMinMm: min, belowCeilingMaxMm: max, fromWallMinMm: wall } = r;
  if (min !== undefined || max !== undefined) {
    if (d.belowCeilingMm === null) out.push("no_ceiling_over_it");
    // A limit under a sloped ceiling is usually measured from its high side. The requirement has no way to say so.
    else if (d.ceilingSloped) out.push("sloped_ceiling");
    else if (min !== undefined && d.belowCeilingMm < min - TOLERANCE_MM) out.push("too_close_to_ceiling");
    else if (max !== undefined && d.belowCeilingMm > max + TOLERANCE_MM) out.push("too_far_below_ceiling");
  }
  if (wall !== undefined && !d.onWall) {
    if (d.fromWallMm === null) out.push("no_single_outline");
    else if (d.fromWallMm < wall - TOLERANCE_MM) out.push("too_close_to_wall");
  }
  return out;
}

function answer(row: SpaceDetection, r: DetectionRequirement, sense: DetectionSense): DetectionAnswer {
  const needed = r.count ?? 1;
  const seen = row.devices.filter((d) => d.senses.includes(sense)).map((d) => ({ id: d.id, mark: d.mark, problems: problemsOf(d, r) }));
  const meets = seen.filter((d) => d.problems.length === 0).map((d) => d.id);
  const others = seen.filter((d) => d.problems.length > 0);
  const maybe = others.filter((d) => !d.problems.some((p) => FAILS.has(p))).length;
  const status = meets.length >= needed ? "as_stated" : meets.length + maybe >= needed ? "unknown" : "not_as_stated";
  return { spaceId: row.spaceId, space: row.space, sense, source: r.source, needed, status, meets, others };
}

/** Throws a `RangeError` for a requirement on something that isn't a space on a level. */
export function detectionReview(elements: Elements, requirements: readonly DetectionRequirement[] = []): DetectionReview {
  const inSpace = new Map<string, DetectionDevice[]>();
  const outsideAnySpace: DetectionDevice[] = [];
  const planned: string[] = [];
  const demolished: string[] = [];
  for (const part of [...elementsOfKind(elements, "part")].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const senses = detectionSenses(elements, part);
    if (!senses.length) continue;
    if (part.phaseDemolished !== undefined) demolished.push(part.id);
    else if (!isPlaced(part)) planned.push(part.id);
    else {
      const space = isLiveElement(elements[part.levelId]) ? spaceOf(elements, part.id) : null;
      const device = deviceIn(elements, part, senses, space);
      if (space) pushTo(inSpace, space.id, device);
      else outsideAnySpace.push(device);
    }
  }
  const spaces = elementsOfKind(elements, "space")
    .filter((s) => s.levelId !== undefined && isLiveElement(elements[s.levelId]))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((s): SpaceDetection => ({ spaceId: s.id, space: spaceLabel(s), devices: inSpace.get(s.id) ?? [] }));
  const byId = new Map(spaces.map((s) => [s.spaceId, s]));
  const answers = requirements.flatMap((r) => {
    const row = byId.get(r.spaceId);
    if (!row) throw new RangeError(`"${r.spaceId}" isn't a space on a level in this model.`);
    return DETECTION_SENSES.filter((s) => r.senses.includes(s)).map((sense) => answer(row, r, sense));
  });
  const asked = new Set(requirements.map((r) => r.spaceId));
  return { note: DETECTION_NOTE, spaces, outsideAnySpace, planned, demolished, requirements: answers, spacesWithNoRequirement: spaces.filter((s) => !asked.has(s.spaceId)).map((s) => s.spaceId) };
}
