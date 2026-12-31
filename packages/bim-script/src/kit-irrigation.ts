// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/** Heads of one zone that share a product, for `civil.irrigationPlan(ctx, spec)`. Leave out what the product data doesn't say: it is listed as unknown. */
export interface IrrigationHeadSpec {
  /** Placed parts. Each is taken to throw along its own rotation (0 degrees is east). */
  readonly ids: readonly string[];
  readonly flow?: Measure;
  /** How far it throws. */
  readonly radius?: Measure;
  /** How wide it throws, degrees, half to each side of where it faces. 360 for a full circle. */
  readonly arcDeg?: number;
  /** The least pressure the product asks for. Shown, never checked. */
  readonly minPressure?: Measure;
  /** Where these figures come from: a product sheet and its edition. */
  readonly source: string;
}
/** Drip lines of one zone that share a product. */
export interface IrrigationDripSpec {
  /** The pipe runs that are the drip line. */
  readonly ids: readonly string[];
  /** What one emitter gives. */
  readonly emitterFlow?: Measure;
  readonly emitterSpacing?: Measure;
  readonly minPressure?: Measure;
  readonly source: string;
}
export interface IrrigationZoneSpec {
  /** A zone with an outline round what is watered. */
  readonly zoneId: string;
  /** The placed part that opens this zone, with a pipe joined to each end. */
  readonly valveId?: string;
  readonly heads?: readonly IrrigationHeadSpec[];
  readonly drip?: readonly IrrigationDripSpec[];
  readonly runMinutes?: number;
  /** Where the run time comes from. Needed with `runMinutes`. */
  readonly runSource?: string;
}
export interface IrrigationPlanSpec {
  /** In the order the controller runs them. */
  readonly zones: readonly IrrigationZoneSpec[];
  /** The part the water comes from, and what it is stated to give. */
  readonly supply?: { readonly partId: string; readonly flow?: Measure; readonly source: string };
  readonly controller?: { readonly stations?: number; readonly windowMinutes?: number; readonly source: string };
  /** Walls, slabs, zones and parts the pipes must stay away from, seen from above. */
  readonly keepClear?: readonly { readonly id: string; readonly distance: Measure; readonly source: string }[];
  /** How far apart the throw is looked at. Default 300 mm. */
  readonly spacing?: Measure;
}

export type IrrigationUnknown = "flow" | "radius" | "arc" | "pressure" | "emitter_flow" | "emitter_spacing";
/** `connected`: by its own zone's valve. `other_valve`: by another zone's. `no_valve`: by the supply with no valve between. `loose`: no pipe joins it. `not_reached`: its pipe comes to no valve. `not_checked`: the zone names no valve. */
export type IrrigationFeed = "connected" | "other_valve" | "no_valve" | "loose" | "not_reached" | "not_checked";
export interface IrrigationDevice {
  readonly id: string;
  readonly kind: "head" | "drip";
  readonly feed: IrrigationFeed;
  readonly valveIds: readonly string[];
  readonly flowLPerMin: number | null;
  readonly unknown: readonly IrrigationUnknown[];
  /** The part of a head's stated throw that a wall, column or floor hides from it. */
  readonly blockedM2: number | null;
  readonly minPressureKPa: number | null;
  readonly source: string;
}
export interface IrrigationThrow {
  /** Zone area reached by stated throws of heads connected to this valve. Null without a valve or complete throws. Supply and pressure are separate checks. */
  readonly valveConnectedM2: number | null;
  readonly coveredM2: number;
  readonly uncoveredM2: number;
  /** Reached by two heads or more. */
  readonly overlapM2: number;
  /** Outside the zone. */
  readonly outsideM2: number;
  /** False when some heads state no throw or arc. */
  readonly complete: boolean;
}
export interface IrrigationZone {
  readonly zoneId: string;
  readonly name: string;
  readonly areaM2: number;
  readonly valveId: string | null;
  /** The way from its valve back to the supply. */
  readonly supply: "connected" | "behind_valve" | "not_reached" | "not_checked";
  readonly devices: readonly IrrigationDevice[];
  /** Null when any device states no flow. */
  readonly demandLPerMin: number | null;
  /** Null when no head states its throw. Drip lines are never given a wetted area. */
  readonly throw: IrrigationThrow | null;
  readonly runMinutes: number | null;
  readonly litresPerRun: number | null;
  readonly overSupply: boolean | null;
  /** Minutes from the start of the cycle. */
  readonly run: { readonly fromMin: number; readonly toMin: number } | null;
}
export interface IrrigationClearance { readonly runId: string; readonly zoneId: string; readonly obstacleId: string; readonly apartMm: number; readonly neededMm: number; readonly crosses: boolean; readonly source: string }
export interface IrrigationPlan {
  readonly zones: readonly IrrigationZone[];
  readonly cycleMinutes: number | null;
  readonly overWindow: boolean | null;
  readonly stationsShort: number | null;
  readonly tooClose: readonly IrrigationClearance[];
  readonly spacingMm: number;
  /** What this doesn't check: pressure, pipe sizes, even watering, backflow and local approval. */
  readonly notVerified: readonly string[];
}

const PLAN = knownOptionKeys<IrrigationPlanSpec>({ zones: true, supply: true, controller: true, keepClear: true, spacing: true });
const ZONE = knownOptionKeys<IrrigationZoneSpec>({ zoneId: true, valveId: true, heads: true, drip: true, runMinutes: true, runSource: true });
const HEAD = knownOptionKeys<IrrigationHeadSpec>({ ids: true, flow: true, radius: true, arcDeg: true, minPressure: true, source: true });
const DRIP = knownOptionKeys<IrrigationDripSpec>({ ids: true, emitterFlow: true, emitterSpacing: true, minPressure: true, source: true });

export function readIrrigationPlan(ctx: ScriptContext, spec: IrrigationPlanSpec): IrrigationPlan {
  const at = "civil.irrigationPlan";
  assertKnownOptions(spec, PLAN, at);
  const flow = (m: Measure) => measureIn(m, "L/min"), pressure = (m: Measure | undefined) => (m ? { minPressureKPa: measureIn(m, "kPa") } : {});
  return ctx.read<IrrigationPlan>("civil.irrigation_plan", {
    zones: spec.zones.map(({ heads, drip, ...z }) => {
      assertKnownOptions({ heads, drip, ...z }, ZONE, at);
      return {
        ...z,
        ...(heads ? { heads: heads.map((h) => {
          assertKnownOptions(h, HEAD, at);
          return { ids: h.ids, source: h.source, ...(h.flow ? { flowLPerMin: flow(h.flow) } : {}), ...(h.radius ? { radiusMm: measureIn(h.radius, "mm") } : {}), ...(h.arcDeg !== undefined ? { arcDeg: h.arcDeg } : {}), ...pressure(h.minPressure) };
        }) } : {}),
        ...(drip ? { drip: drip.map((d) => {
          assertKnownOptions(d, DRIP, at);
          return { ids: d.ids, source: d.source, ...(d.emitterFlow ? { emitterLPerHour: flow(d.emitterFlow) * 60 } : {}), ...(d.emitterSpacing ? { emitterSpacingMm: measureIn(d.emitterSpacing, "mm") } : {}), ...pressure(d.minPressure) };
        }) } : {}),
      };
    }),
    ...(spec.supply ? { supply: { partId: spec.supply.partId, source: spec.supply.source, ...(spec.supply.flow ? { flowLPerMin: flow(spec.supply.flow) } : {}) } } : {}),
    ...(spec.controller ? { controller: spec.controller } : {}),
    ...(spec.keepClear ? { keepClear: spec.keepClear.map((k) => ({ id: k.id, distanceMm: measureIn(k.distance, "mm"), source: k.source })) } : {}),
    ...(spec.spacing ? { spacingMm: measureIn(spec.spacing, "mm") } : {}),
  });
}
