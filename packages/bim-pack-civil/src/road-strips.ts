// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { isLiveElement, recordSlots, recordsOfKinds, type BimElement, type Component, type PathPlacement, type UnitSystem } from "@permitzip/bim-kernel";
import { CIVIL_CLASS } from "./ids";
import { foldStation, roadPath, roadStations, ROAD_JOINT_MAX_DEG, type RoadPath, type RoadPathProblem, type StripSection } from "./road-geometry";
import { civilStationText } from "./stationing";

/** A road's stored strips and the centreline they follow, as records. What they draw is in roads.ts. */

export const ROAD_STRIP_KIND = "civil.road_strip";
export const ROAD_STRIP_USES = ["lane", "shoulder", "parking", "cycle_lane", "median", "gutter", "curb", "sidewalk", "verge"] as const;
export type RoadStripUse = (typeof ROAD_STRIP_USES)[number];

const id = z.string().trim().min(1).max(120);
const mm = z.number().finite();
/** What one strip stores. Loose, so a field a newer version adds is kept. */
export const stripShape = {
  name: id,
  levelId: id,
  roadId: id,
  roadName: id,
  alignmentId: id,
  use: z.enum(ROAD_STRIP_USES),
  side: z.enum(["left", "right"]),
  /** Distance from the centreline to the strip's near edge. */
  innerMm: mm.min(0).max(200_000),
  widthMm: mm.min(10).max(50_000),
  /** Height of the near edge above the centreline, then of the far edge above the near one. */
  innerRiseMm: mm.min(-20_000).max(20_000),
  riseMm: mm.min(-20_000).max(20_000),
  /** Measured straight down. Absent: not stated, drawn as a thin skin and given no volume. */
  depthMm: mm.min(1).max(10_000).optional(),
  fromStationMm: mm.optional(),
  toStationMm: mm.optional(),
};
export const storedStrip = z.looseObject({ kind: z.literal(ROAD_STRIP_KIND), id: z.string(), ...stripShape, values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional() });
export type RoadStrip = z.output<typeof storedStrip>;

export function readRoadStrip(record: object | undefined): RoadStrip | null {
  const read = storedStrip.safeParse(record);
  return read.success ? read.data : null;
}

export function stripSection(strip: Pick<RoadStrip, "side" | "innerMm" | "widthMm" | "innerRiseMm" | "riseMm">): StripSection {
  const sign = strip.side === "left" ? 1 : -1;
  return { innerOffsetMm: strip.innerMm === 0 ? 0 : sign * strip.innerMm, outerOffsetMm: sign * (strip.innerMm + strip.widthMm), innerRiseMm: strip.innerRiseMm, outerRiseMm: strip.innerRiseMm + strip.riseMm };
}

type Elements = Readonly<Record<string, BimElement>>;

// A solve reads the same through road for each side road. Index immutable
// records once per snapshot and decode only the requested road. A draft
// never outlives this read and no mutable parsed result is shared.
const stripsByRoad = new WeakMap<Elements, Map<string, BimElement[]>>();
function candidateStrips(elements: Elements, roadId?: string): readonly BimElement[] {
  if (roadId === undefined) return recordsOfKinds(elements, [ROAD_STRIP_KIND]);
  let index = stripsByRoad.get(elements);
  if (!index) {
    index = new Map<string, BimElement[]>();
    for (const el of recordsOfKinds(elements, [ROAD_STRIP_KIND])) {
      if (!("roadId" in el) || typeof el.roadId !== "string") continue;
      const id = el.roadId.trim();
      const group = index.get(id);
      if (group) group.push(el);
      else index.set(id, [el]);
    }
    if (recordSlots(elements)) stripsByRoad.set(elements, index);
  }
  return index.get(roadId) ?? [];
}

/** The strips of one road, live, in the order they lie from the far left to the far right. */
export function roadStrips(elements: Elements, roadId?: string): RoadStrip[] {
  const out: RoadStrip[] = [];
  for (const el of candidateStrips(elements, roadId)) {
    const strip = isLiveElement(el) ? readRoadStrip(el) : null;
    if (strip && (roadId === undefined || strip.roadId === roadId)) out.push(strip);
  }
  const at = (s: RoadStrip): number => (s.side === "left" ? s.innerMm : -s.innerMm - 0.001);
  return out.sort((a, b) => a.roadId.localeCompare(b.roadId) || at(b) - at(a));
}

/**
 * What a guest's copy calls a road: its centreline and stations, never the name it has in the project. Strips that make one road
 * still match each other and the junctions on it.
 */
export function guestRoadId(strip: Pick<RoadStrip, "alignmentId" | "fromStationMm" | "toStationMm">): string {
  return `${strip.alignmentId}@${strip.fromStationMm ?? ""}:${strip.toStationMm ?? ""}`;
}

/** The stationed centreline an element is, or null. */
export function alignmentPath(elements: Elements, alignmentId: string): { readonly element: Component; readonly path: PathPlacement; readonly levelMm: number } | null {
  const el = elements[alignmentId];
  if (el?.kind !== "component" || !isLiveElement(el) || el.classId !== CIVIL_CLASS.alignment || el.placement?.kind !== "path") return null;
  const level = elements[el.placement.levelId];
  return level?.kind === "level" && isLiveElement(level) ? { element: el, path: el.placement, levelMm: level.elevationMm } : null;
}

/** The centreline a strip follows, cut to its stations, or why it can't be read. */
export function pathOfStrip(elements: Elements, strip: Pick<RoadStrip, "alignmentId" | "fromStationMm" | "toStationMm">): RoadPath | RoadPathProblem | null {
  const found = alignmentPath(elements, strip.alignmentId);
  if (!found) return null;
  return roadPath(found.path, found.levelMm, { ...(strip.fromStationMm !== undefined ? { fromMm: strip.fromStationMm } : {}), ...(strip.toStationMm !== undefined ? { toMm: strip.toStationMm } : {}) });
}

/** What stops a road being drawn on its centreline, in words, or null. */
export function roadPathWords(path: RoadPathProblem | null, alignmentId: string, units: UnitSystem): string {
  if (!path) return `its centreline ${alignmentId} isn't in the model, or isn't a stationed path on a level`;
  const at = civilStationText(path.stationMm, units);
  if (path.problem === "sharp_corner") return `its centreline turns ${Math.abs(path.turnDeg).toFixed(1)} degrees at ${at} with no curve. Give that corner a radius (up to ${ROAD_JOINT_MAX_DEG} degrees needs none)`;
  return path.problem === "off_alignment" ? `${at} is past the end of its centreline` : "it has no length along its centreline";
}

/** What stops one strip being drawn, in words, or null when it is drawn. */
export function stripProblem(elements: Elements, strip: RoadStrip, units: UnitSystem): string | null {
  const path = pathOfStrip(elements, strip);
  if (!path || "problem" in path) return roadPathWords(path, strip.alignmentId, units);
  const { innerOffsetMm, outerOffsetMm } = stripSection(strip);
  const fold = foldStation(path, outerOffsetMm) ?? foldStation(path, innerOffsetMm);
  if (fold !== null) return `the curve at ${civilStationText(fold, units)} is too tight for it, so it would fold over itself`;
  return roadStations(path) ? null : "it needs more sections than one strip can hold. Split the road by station";
}
