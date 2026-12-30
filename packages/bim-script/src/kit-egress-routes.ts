// SPDX-License-Identifier: Apache-2.0
import { egressRoutes, type EgressReport, type EgressRouteSpec } from "@permitzip/bim-pack-architecture";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, sliceOf } from "./working";

export interface EgressRoutesSpec {
  /** Each route's name and the places it goes through in order: rooms, doors and stairs by id, number or mark. */
  readonly routes: readonly EgressRouteSpec[];
  /** The width kept clear all the way. Yours to give: no code is assumed. */
  readonly width: Measure;
  /** The width kept clear in a doorway. Default: `width`. */
  readonly doorWidth?: Measure;
  /** The longest a route may be. */
  readonly longest?: Measure;
  /** The longest two routes from one place may run together. */
  readonly longestShared?: Measure;
  /** Ids in `unreadIds` or `linkedNearIds`, such as a ground surface or a linked wall you go through at a door, that a person looked at and says are not in the way. */
  readonly setAside?: readonly string[];
}

const OPTIONS = knownOptionKeys<EgressRoutesSpec>({ routes: true, width: true, doorWidth: true, longest: true, longestShared: true, setAside: true });
const ROUTE_OPTIONS = knownOptionKeys<EgressRouteSpec>({ name: true, stops: true });

export function readEgressRoutes(ctx: ScriptContext, spec: EgressRoutesSpec): EgressReport {
  assertKnownOptions(spec, OPTIONS, "egressRoutes");
  for (const route of spec.routes) assertKnownOptions(route, ROUTE_OPTIONS, "egressRoutes.routes");
  const mm = (value: Measure | undefined, what: string): number | undefined => {
    if (value === undefined) return undefined;
    if (value?.kind !== "length") throw new ScriptRunError(`building.egressRoutes: ${what} must be a length with a unit, such as units.ft(3).`);
    return measureIn(value, "mm");
  };
  const widthMm = mm(spec.width, "width");
  if (widthMm === undefined) throw new ScriptRunError("building.egressRoutes: give width, the clear width each route must have.");
  const doorWidthMm = mm(spec.doorWidth, "doorWidth"), longestMm = mm(spec.longest, "longest"), longestSharedMm = mm(spec.longestShared, "longestShared");
  const slice = sliceOf(ctx);
  return onCompleteWorking(ctx, "building.egressRoutes", (model) => {
    const read = egressRoutes(model, {
      routes: spec.routes, widthMm, ...(doorWidthMm === undefined ? {} : { doorWidthMm }), ...(longestMm === undefined ? {} : { longestMm }),
      ...(longestSharedMm === undefined ? {} : { longestSharedMm }), ...(spec.setAside ? { setAside: spec.setAside } : {}),
      linked: slice?.linkedSources ?? [], linkedUnread: slice?.linkedUnread ?? [], linkedIncomplete: !!slice?.linkedIncomplete,
    });
    if ("refused" in read) throw new ScriptRunError(`building.egressRoutes: ${read.refused}`);
    return read;
  });
}
