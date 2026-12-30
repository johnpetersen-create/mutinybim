// SPDX-License-Identifier: Apache-2.0
import type { ModelState, Vec2 } from "@permitzip/bim-kernel";
import {
  elementShape,
  ServicesInZoneError,
  servicesInZone,
  type P3,
  type ServiceCircuitInfo,
  type ServicesInZonePlanRegionMm,
  type ServicesInZoneSpec,
} from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import type { Point3Spec } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onCompleteWorking } from "./working";

/** A stretch of a wall's face: along it from its start, and up from its base. */
export interface ServicesInRegion {
  readonly from: Measure;
  readonly to: Measure;
  readonly bottom: Measure;
  readonly top: Measure;
}

/** A rectangle in plan: two opposite corners, in either order. */
export interface ServicesInPlanRegion {
  readonly from: PlanPoint;
  readonly to: PlanPoint;
}

/** Which zone `checks.servicesIn` looks in, and how far past it a body still counts. */
export type ServicesInSpec =
  | {
      /** A wall: through its thickness, over `region` (default: the whole wall). */
      readonly wall: string;
      /** The face depths are measured from: `"left"` (default) or `"right"` of the wall's start-to-end line. */
      readonly face?: "left" | "right";
      readonly region?: ServicesInRegion;
      /** Also look this far past the wall's far face (default 0). */
      readonly behind?: Measure;
      readonly margin?: Measure;
    }
  | {
      /** A wall opening, saved or planned in the same script: the hole it cuts through its wall. */
      readonly opening: string;
      readonly face?: "left" | "right";
      readonly margin?: Measure;
    }
  | {
      /** A box in model coordinates; z is the elevation. */
      readonly box: { readonly min: Point3Spec; readonly max: Point3Spec };
      readonly margin?: Measure;
    }
  | {
      /** A floor slab: through its thickness, over `region` (default: all of it, less its openings). */
      readonly floor: string;
      /** The face depths are measured from: `"top"` (default, the floor above) or `"bottom"` (the ceiling side below). */
      readonly face?: "top" | "bottom";
      readonly region?: ServicesInPlanRegion;
      /** In place of a region: the opening in the slab this plan point is in (a shaft, a `building.floorOpening` cut), through the slab. */
      readonly openingAt?: PlanPoint;
      /** Also look this far past the slab's far face (default 0): the space under it read from the top, over it from the bottom. */
      readonly behind?: Measure;
      readonly margin?: Measure;
    }
  | {
      /** A ceiling: from its underside up through it and the space above it, over `region` (default: all of it, less its openings). Depths are from the underside. */
      readonly ceiling: string;
      readonly region?: ServicesInPlanRegion;
      /** How far above the ceiling's top to look. Default: up to the underside of the floor slab over it, else to the next level. */
      readonly above?: Measure;
      readonly margin?: Measure;
    };

/** The panel circuit or feeder an electrical item is on. Model data only: it never says the circuit is off. */
export type ServiceCircuit = ServiceCircuitInfo;

export interface ServiceInZone {
  readonly id: string;
  /** The record kind: `run_segment`, `run_fitting`, `part`, or an add-on's kind. */
  readonly element: string;
  /** `pipe`, `duct`, `conduit` or `profile` (cable tray, busway) for runs; a part's category (`electrical_device`, `plumbing_fixture`). */
  readonly kind: string;
  readonly name: string;
  readonly system: string | null;
  readonly systemId: string | null;
  /** What it carries, in words: its system's kind ("Domestic cold water", "Supply air", "Power"). */
  readonly carries: string | null;
  readonly size: string | null;
  /** From the chosen face into the wall to the nearest part of its body in the zone; 0 when it reaches the face. Null for a box zone. */
  readonly depthFromFace: Measure | null;
  /** 0 when the body passes through the zone; else how far outside it is (within the margin). */
  readonly gap: Measure;
  readonly circuits: readonly ServiceCircuit[];
}

export interface ServicesInResult {
  readonly zone: {
    /** `floor_opening` is an opening in a floor slab, read through the slab. */
    readonly kind: "wall" | "opening" | "box" | "floor" | "floor_opening" | "ceiling";
    readonly wallId: string | null;
    readonly openingId: string | null;
    readonly floorId: string | null;
    readonly ceilingId: string | null;
    readonly face: "left" | "right" | "top" | "bottom" | null;
    /** The zone's extent in model coordinates, before the margin. */
    readonly min: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
    readonly max: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  };
  readonly margin: Measure;
  /** Nearest to the face first, then by id. */
  readonly items: readonly ServiceInZone[];
  /**
   * Services that could be in the zone but weren't checked: their shape or body couldn't be read. One whose
   * stored points put it well clear of the zone (more than 3 m past the margin) is left out.
   */
  readonly notChecked: readonly { readonly id: string; readonly element: string; readonly reason: string }[];
  readonly note: string;
}

const WALL_KEYS = knownOptionKeys<Extract<ServicesInSpec, { wall: string }>>({ wall: true, face: true, region: true, behind: true, margin: true });
const OPENING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { opening: string }>>({ opening: true, face: true, margin: true });
const BOX_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>>({ box: true, margin: true });
const FLOOR_KEYS = knownOptionKeys<Extract<ServicesInSpec, { floor: string }>>({ floor: true, face: true, region: true, openingAt: true, behind: true, margin: true });
const CEILING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { ceiling: string }>>({ ceiling: true, region: true, above: true, margin: true });
const REGION_KEYS = knownOptionKeys<ServicesInRegion>({ from: true, to: true, bottom: true, top: true });
const PLAN_REGION_KEYS = knownOptionKeys<ServicesInPlanRegion>({ from: true, to: true });
const PLAN_POINT_KEYS = knownOptionKeys<PlanPoint>({ x: true, y: true });

function fail(message: string): never {
  throw new ScriptBuildError(`checks.servicesIn: ${message}`);
}

function lengthMm(m: Measure | undefined, what: string): number {
  if (m?.kind !== "length" || !Number.isFinite(m.value)) fail(`give ${what} as a length (units.ft, units.mm).`);
  return measureIn(m, "mm");
}

const ALL_KEYS = new Set([...WALL_KEYS, ...OPENING_KEYS, ...BOX_KEYS, ...FLOOR_KEYS, ...CEILING_KEYS]);
const ZONE_NAMES = ["wall", "opening", "box", "floor", "ceiling"] as const;
const BOUNDS_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>["box"]>({ min: true, max: true });
const POINT_KEYS = knownOptionKeys<Point3Spec>({ x: true, y: true, z: true });

function validateZoneOptions(spec: ServicesInSpec): void {
  if (!spec || typeof spec !== "object") fail("give a wall, an opening, a floor, a ceiling or a box.");
  const named = ZONE_NAMES.filter((k) => k in spec);
  if (named.length !== 1) {
    assertKnownOptions(spec, ALL_KEYS, "checks.servicesIn");
    fail("give exactly one of wall, opening, floor, ceiling or box.");
  }
  const planRegion = (region: unknown) => {
    if (!region || typeof region !== "object") return;
    assertKnownOptions(region, PLAN_REGION_KEYS, "checks.servicesIn region");
    for (const corner of ["from", "to"] as const) {
      const p = (region as Record<string, unknown>)[corner];
      if (p && typeof p === "object") assertKnownOptions(p, PLAN_POINT_KEYS, `checks.servicesIn region.${corner}`);
    }
  };
  if ("floor" in spec) {
    assertKnownOptions(spec, FLOOR_KEYS, "checks.servicesIn");
    planRegion(spec.region);
    if (spec.openingAt && typeof spec.openingAt === "object") assertKnownOptions(spec.openingAt, PLAN_POINT_KEYS, "checks.servicesIn openingAt");
  } else if ("ceiling" in spec) {
    assertKnownOptions(spec, CEILING_KEYS, "checks.servicesIn");
    planRegion(spec.region);
  } else if ("box" in spec) {
    assertKnownOptions(spec, BOX_KEYS, "checks.servicesIn");
    if (spec.box) {
      assertKnownOptions(spec.box, BOUNDS_KEYS, "checks.servicesIn box");
      if (spec.box.min) assertKnownOptions(spec.box.min, POINT_KEYS, "checks.servicesIn box.min");
      if (spec.box.max) assertKnownOptions(spec.box.max, POINT_KEYS, "checks.servicesIn box.max");
    }
  } else if ("opening" in spec) {
    assertKnownOptions(spec, OPENING_KEYS, "checks.servicesIn");
  } else {
    assertKnownOptions(spec, WALL_KEYS, "checks.servicesIn");
    if (spec.region) assertKnownOptions(spec.region, REGION_KEYS, "checks.servicesIn region");
  }
}

function toPlanRegionMm(region: ServicesInPlanRegion | undefined): ServicesInZonePlanRegionMm | undefined {
  if (region === undefined) return undefined;
  if (!region || typeof region !== "object") fail("give region as { from, to }, two opposite plan corners.");
  return {
    from: { x: lengthMm(region.from?.x, "region.from.x"), y: lengthMm(region.from?.y, "region.from.y") },
    to: { x: lengthMm(region.to?.x, "region.to.x"), y: lengthMm(region.to?.y, "region.to.y") },
  };
}

function toPoint3Mm(p: Point3Spec | undefined, what: string): P3 {
  return {
    x: lengthMm(p?.x, `box.${what}.x`),
    y: lengthMm(p?.y, `box.${what}.y`),
    z: lengthMm(p?.z, `box.${what}.z`),
  };
}

function toPlanPointMm(p: PlanPoint | undefined, what: string): Vec2 {
  return { x: lengthMm(p?.x, `${what}.x`), y: lengthMm(p?.y, `${what}.y`) };
}

function toZoneSpec(spec: ServicesInSpec): ServicesInZoneSpec {
  const marginMm = spec.margin === undefined ? undefined : lengthMm(spec.margin, "margin");
  if ("floor" in spec) {
    return {
      floor: spec.floor,
      ...(spec.face !== undefined ? { face: spec.face } : {}),
      ...(spec.region !== undefined ? { region: toPlanRegionMm(spec.region) } : {}),
      ...(spec.openingAt !== undefined ? { openingAt: toPlanPointMm(spec.openingAt, "openingAt") } : {}),
      ...(spec.behind !== undefined ? { behindMm: lengthMm(spec.behind, "behind") } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("ceiling" in spec) {
    return {
      ceiling: spec.ceiling,
      ...(spec.region !== undefined ? { region: toPlanRegionMm(spec.region) } : {}),
      ...(spec.above !== undefined ? { aboveMm: lengthMm(spec.above, "above") } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("box" in spec) {
    return {
      box: { min: toPoint3Mm(spec.box?.min, "min"), max: toPoint3Mm(spec.box?.max, "max") },
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("opening" in spec) {
    return {
      opening: spec.opening,
      ...(spec.face !== undefined ? { face: spec.face } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  let region: { fromMm: number; toMm: number; bottomMm: number; topMm: number } | undefined;
  if (spec.region !== undefined) {
    if (!spec.region || typeof spec.region !== "object") fail("give region as { from, to, bottom, top }.");
    region = {
      fromMm: lengthMm(spec.region.from, "region.from"),
      toMm: lengthMm(spec.region.to, "region.to"),
      bottomMm: lengthMm(spec.region.bottom, "region.bottom"),
      topMm: lengthMm(spec.region.top, "region.top"),
    };
  }
  return {
    wall: spec.wall,
    ...(spec.face !== undefined ? { face: spec.face } : {}),
    ...(region !== undefined ? { region } : {}),
    ...(spec.behind !== undefined ? { behindMm: lengthMm(spec.behind, "behind") } : {}),
    ...(marginMm !== undefined ? { marginMm } : {}),
  };
}

const mmOut = (v: number): Measure => measure("length", v, "mm");
const xyzOut = (p: P3) => ({ x: mmOut(p.x), y: mmOut(p.y), z: mmOut(p.z) });

/** The services in a zone of the model as it is now, the script's own edits included. */
export function servicesIn(ctx: ScriptContext, spec: ServicesInSpec): ServicesInResult {
  validateZoneOptions(spec);
  return onCompleteWorking(ctx, "checks.servicesIn", (model: ModelState) => {
    try {
      const zoneSpec = toZoneSpec(spec);
      const result = servicesInZone(model, zoneSpec, { readShape: elementShape });
      return {
        zone: {
          kind: result.zone.kind,
          wallId: result.zone.wallId,
          openingId: result.zone.openingId,
          floorId: result.zone.floorId,
          ceilingId: result.zone.ceilingId,
          face: result.zone.face,
          min: xyzOut(result.zone.min),
          max: xyzOut(result.zone.max),
        },
        margin: mmOut(result.marginMm),
        items: result.items.map((item) => ({
          id: item.id,
          element: item.element,
          kind: item.kind,
          name: item.name,
          system: item.system,
          systemId: item.systemId,
          carries: item.carries,
          size: item.size,
          depthFromFace: item.depthFromFaceMm === null ? null : mmOut(item.depthFromFaceMm),
          gap: mmOut(item.gapMm),
          circuits: item.circuits,
        })),
        notChecked: result.notChecked,
        note: result.note,
      };
    } catch (err) {
      if (err instanceof ServicesInZoneError) fail(err.message);
      throw err;
    }
  });
}
