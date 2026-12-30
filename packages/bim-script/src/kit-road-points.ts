// SPDX-License-Identifier: Apache-2.0
/** `civil.roadPoints` (#221): where to put a sign, a light or a tree beside a road. */
import { isReadonlyArray } from "@permitzip/bim-kernel";
import type { Measure } from "@permitzip/bim-units";
import { measureIn } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { RoadStripUse } from "./kit-roads";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/** Give `at`, or `along`: one of the two. Offsets are from the centreline, + left of travel. */
export interface RoadPointsSpec {
  readonly road: string;
  readonly at?: readonly { readonly station: Measure; readonly offset: Measure }[];
  /** A point every so far, from the road's start to its end unless `from` and `to` say otherwise. */
  readonly along?: { readonly offset: Measure; readonly every: Measure; readonly from?: Measure; readonly to?: Measure };
}

export interface RoadPoint {
  readonly stationMm: number;
  readonly station: string;
  readonly offsetMm: number;
  /** `in_junction`: a junction has opened the strip here. `off_strips`: past the last strip, or in a gap. `off_road`: the road doesn't reach this station. */
  readonly status: "on_strip" | "in_junction" | "off_strips" | "off_road";
  /** Plan position, mm. Null off the road. */
  readonly x: number | null;
  readonly y: number | null;
  /** The way the road runs, in degrees counterclockwise from plan +x. */
  readonly headingDeg: number | null;
  readonly stripId: string | null;
  readonly use: RoadStripUse | null;
  /** The strip's surface, in the model's elevations. Null unless on a strip. */
  readonly elevationMm: number | null;
}
export interface RoadPoints { readonly roadId: string; readonly name: string; readonly points: readonly RoadPoint[] }

const OPTIONS = knownOptionKeys<RoadPointsSpec>({ road: true, at: true, along: true });
const AT_OPTIONS = knownOptionKeys<NonNullable<RoadPointsSpec["at"]>[number]>({ station: true, offset: true });
const ALONG_OPTIONS = knownOptionKeys<NonNullable<RoadPointsSpec["along"]>>({ offset: true, every: true, from: true, to: true });

export function pointsBesideRoad(ctx: ScriptContext, spec: RoadPointsSpec): RoadPoints {
  const helper = "civil.roadPoints";
  assertKnownOptions(spec, OPTIONS, helper);
  const mm = (v: Measure, what: string): number => {
    try {
      return measureIn(v, "mm");
    } catch {
      throw new ScriptRunError(`${helper}: ${what} must be a length, such as units.m(10).`);
    }
  };
  if ((spec.at === undefined) === (spec.along === undefined)) throw new ScriptRunError(`${helper} takes at or along, one of the two.`);
  if (spec.at !== undefined) {
    if (!isReadonlyArray(spec.at)) throw new ScriptRunError(`${helper}: give at as a list of stations and offsets.`);
    return ctx.read<RoadPoints>("civil.road_points", { roadId: spec.road, at: spec.at.map((p, i) => {
      if (!p || typeof p !== "object") throw new ScriptRunError(`${helper}: give a station and offset for point ${i + 1}.`);
      assertKnownOptions(p, AT_OPTIONS, `${helper} at ${i + 1}`);
      return { stationMm: mm(p.station, `station ${i + 1}`), offsetMm: mm(p.offset, `offset ${i + 1}`) };
    }) });
  }
  const { along } = spec;
  if (!along) throw new ScriptRunError(`${helper} takes at or along, one of the two.`);
  assertKnownOptions(along, ALONG_OPTIONS, `${helper} along`);
  return ctx.read<RoadPoints>("civil.road_points", { roadId: spec.road, along: {
    offsetMm: mm(along.offset, "offset"), everyMm: mm(along.every, "every"),
    ...(along.from !== undefined ? { fromMm: mm(along.from, "from") } : {}), ...(along.to !== undefined ? { toMm: mm(along.to, "to") } : {}),
  } });
}
