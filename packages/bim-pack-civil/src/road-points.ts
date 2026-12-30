// SPDX-License-Identifier: Apache-2.0
import { asElementId, unitSystemOf, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { offsetPoint, ROAD_TOLERANCE_MM, roadStationAt } from "./road-geometry";
import { junctionsSolved, ROAD_JUNCTION_KIND, stripCuts } from "./road-junction-solve";
import { pathOfStrip, ROAD_STRIP_KIND, roadStrips, stripProblem, stripSection, type RoadStripUse } from "./road-strips";
import { civilStationText } from "./stationing";

/**
 * Where a sign, a light or a tree goes beside a road: the plan point at a station and an offset from the centreline,
 * the way the road runs there, and the strip under it with its height. A strip a junction has opened isn't there, so
 * a point on it says so. It places nothing and sets no spacing: both are the caller's (#221).
 */

export const ROAD_POINTS_MAX = 1000;

export type RoadPointStatus =
  /** On a strip of this road. */
  | "on_strip"
  /** On a strip a junction has opened here, so there's no strip to stand on. */
  | "in_junction"
  /** Beside the road, past its last strip or in a gap between two. */
  | "off_strips"
  /** The road doesn't reach this station. */
  | "off_road";

export interface RoadPoint {
  readonly stationMm: number;
  readonly station: string;
  /** From the centreline, + left of travel. */
  readonly offsetMm: number;
  readonly status: RoadPointStatus;
  /** Plan position. Null off the road. */
  readonly x: number | null;
  readonly y: number | null;
  /** The way the road runs, in degrees counterclockwise from plan +x. Null off the road. */
  readonly headingDeg: number | null;
  readonly stripId: ElementId | null;
  readonly use: RoadStripUse | null;
  /** The strip's surface in the model's elevations. Null unless on a strip. */
  readonly elevationMm: number | null;
}

export interface RoadPoints { readonly roadId: string; readonly name: string; readonly points: readonly RoadPoint[] }

const finite = z.number().finite().min(-1e9).max(1e9);
const inputSchema = z.union([
  z.strictObject({ roadId: z.string().trim().min(1).max(120), at: z.array(z.strictObject({ stationMm: finite, offsetMm: finite })).min(1).max(ROAD_POINTS_MAX) }),
  z.strictObject({ roadId: z.string().trim().min(1).max(120), along: z.strictObject({ offsetMm: finite, everyMm: finite.positive(), fromMm: finite.optional(), toMm: finite.optional() }) }),
]);
export type RoadPointsInput = z.infer<typeof inputSchema>;

export function roadPoints(model: ModelState, input: RoadPointsInput): RoadPoints | { readonly refused: string } {
  return readPoints(model, input);
}

function readPoints(model: ModelState, candidate: unknown): RoadPoints | { readonly refused: string } {
  const parsed = inputSchema.safeParse(candidate);
  if (!parsed.success) return { refused: `civil.road_points takes a road's id, and either up to ${ROAD_POINTS_MAX} stations with offsets or an offset and a spacing above zero.` };
  const input = parsed.data;
  const { elements } = model;
  const units = unitSystemOf(model);
  const strips = roadStrips(elements, input.roadId);
  const [first] = strips;
  if (!first) return { refused: `There's no road ${input.roadId} in this model.` };
  if (strips.some((s) => s.alignmentId !== first.alignmentId || s.fromStationMm !== first.fromStationMm || s.toStationMm !== first.toStationMm)) return { refused: `Give all of ${first.roadName}'s strips the same centreline and end stations first.` };
  for (const strip of strips) {
    const problem = stripProblem(elements, strip, units);
    if (problem) return { refused: `${strip.name} isn't drawn: ${problem}.` };
  }
  const road = pathOfStrip(elements, first);
  if (!road || "problem" in road) return { refused: `${first.roadName}'s centreline can't be read.` };

  let asked: readonly { readonly stationMm: number; readonly offsetMm: number }[];
  if ("at" in input) asked = input.at;
  else {
    const { offsetMm, everyMm, fromMm = road.fromMm, toMm = road.toMm } = input.along;
    if (toMm < fromMm) return { refused: "The last station comes before the first." };
    // Correct roundoff at a whole number of intervals, never extend the requested range by a drawing tolerance.
    const intervals = (toMm - fromMm) / everyMm;
    const count = Math.floor(intervals + 4 * Number.EPSILON * intervals) + 1;
    if (count > ROAD_POINTS_MAX) return { refused: `That's ${count} points. Ask for ${ROAD_POINTS_MAX} or fewer.` };
    asked = Array.from({ length: count }, (_, i) => ({ stationMm: Math.min(toMm, fromMm + i * everyMm), offsetMm }));
  }

  // A draft cannot cache junction solutions across reads. Solve just once for this batch.
  const solved = junctionsSolved(elements);
  const lanes = strips.map((strip) => {
    const c = stripSection(strip);
    return { strip, c, lo: Math.min(c.innerOffsetMm, c.outerOffsetMm), hi: Math.max(c.innerOffsetMm, c.outerOffsetMm), cuts: stripCuts(elements, strip, solved) };
  }).sort((a, b) => a.strip.innerMm - b.strip.innerMm);
  return {
    roadId: input.roadId, name: first.roadName,
    points: asked.map(({ stationMm, offsetMm }): RoadPoint => {
      const named = { stationMm, station: civilStationText(stationMm, units), offsetMm };
      const at = stationMm < road.fromMm - ROAD_TOLERANCE_MM || stationMm > road.toMm + ROAD_TOLERANCE_MM ? null : roadStationAt(road, stationMm);
      if (!at) return { ...named, status: "off_road", x: null, y: null, headingDeg: null, stripId: null, use: null, elevationMm: null };
      const headingDeg = (Math.atan2(-at.left.x, at.left.y) * 180) / Math.PI;
      const here = { ...named, ...offsetPoint(at, offsetMm), headingDeg };
      // Where two strips meet, the one nearer the centreline has the point.
      const on = lanes.find((l) => offsetMm >= l.lo - ROAD_TOLERANCE_MM && offsetMm <= l.hi + ROAD_TOLERANCE_MM);
      if (!on) return { ...here, status: "off_strips", stripId: null, use: null, elevationMm: null };
      const strip = { stripId: asElementId(on.strip.id), use: on.strip.use };
      if (on.cuts.some((c) => stationMm >= c.fromMm - ROAD_TOLERANCE_MM && stationMm <= c.toMm + ROAD_TOLERANCE_MM)) return { ...here, ...strip, status: "in_junction", elevationMm: null };
      const { innerOffsetMm, outerOffsetMm, innerRiseMm, outerRiseMm } = on.c;
      const t = Math.min(1, Math.max(0, (offsetMm - innerOffsetMm) / (outerOffsetMm - innerOffsetMm)));
      return { ...here, ...strip, status: "on_strip", elevationMm: at.z + innerRiseMm + t * (outerRiseMm - innerRiseMm) };
    }),
  };
}

export const CIVIL_ROAD_POINTS_READ: PackReadDef = {
  id: "civil.road_points",
  label: "Plan points beside a road at stations and offsets, with the strip and height there",
  run(model, input, scope) {
    // An unread junction would leave its opening looking like a strip.
    const missing = scope?.complete ? [] : [ROAD_STRIP_KIND, ROAD_JUNCTION_KIND, "component", "level"].filter((kind) => !scope?.holdsAll(kind));
    if (missing.length > 0) return { refused: `To place points beside a road, include ${missing.join(", ")} in the script's reads.` };
    return readPoints(model, input);
  },
};
