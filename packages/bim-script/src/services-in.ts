// SPDX-License-Identifier: Apache-2.0
import {
  disciplineAncestors,
  layoutCoordinateText,
  serviceById,
  storedLayoutPointName,
  type BimElement,
  type ModelState,
  type Vec2,
} from "@permitzip/bim-kernel";
import { describeLayoutBasis, layoutBasisOf, layoutPointToSite } from "@permitzip/bim-kernel/formats";
import {
  elementShape,
  ServicesInZoneError,
  servicesInZone,
  type P3,
  type ServiceCircuitInfo,
  type ServiceInZoneItem,
  type ServicesInZonePlanRegionMm,
  type ServicesInZoneSpec,
} from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import type { Point3Spec } from "./kit-documents";
import type { LayoutPointRow, LayoutPointSet } from "./kit-layout-points";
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

/** Options for `checks.servicesInLayoutPoints`. */
export interface ServicesInLayoutPointsOptions {
  /** Also emit cut/core zone reference points (`code: "cut_zone"`): center and corners/bounds. Default false. */
  readonly includeZoneBounds?: boolean;
  /** For straight run segments spanning across the zone (>= 1 mm), also emit entry (`-S`) and exit (`-E`) points. Default false. */
  readonly endpoints?: boolean;
  /** Optional short prefix (1 to 16 chars, no commas, quotes or line breaks) prepended to point names so multiple zones stay unique in one job. */
  readonly prefix?: string;
}

/** What a stakeout point from `checks.servicesInLayoutPoints` marks. */
export type ServicesInLayoutPointRole = "crossing" | "entry" | "exit" | "zone_center" | "zone_bound";

/** Trade grouping of a hidden service stakeout point. */
export type ServicesInLayoutPointTrade = "plumbing" | "hvac" | "electrical" | "fire_protection" | "other";

/** One hidden-service or cut-zone stakeout point with model coordinates, `#2277` survey site coordinates, and field metadata. */
export interface ServicesInLayoutPoint extends LayoutPointRow {
  readonly name: string;
  readonly code: string;
  /** Model coordinates in millimetres (accepted directly by `documents.exportModel`). */
  readonly local: { readonly x: number; readonly y: number; readonly z: number };
  /** Model coordinates as typed length Measures. */
  readonly model: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  /** Site coordinates in the saved survey CRS linear unit, or null when no survey basis is saved. */
  readonly site: { readonly northing: number; readonly easting: number; readonly elevation: number } | null;
  readonly role: ServicesInLayoutPointRole;
  /** Source model element id, or null for cut-zone reference points (`code: "cut_zone"`). */
  readonly elementId: string | null;
  /** Element record kind (`run_segment`, `run_fitting`, `part`, ...), or null for cut-zone points. */
  readonly element: string | null;
  /** Service kind (`pipe`, `duct`, `conduit`, `profile`, part category), or null for cut-zone points. */
  readonly kind: string | null;
  readonly trade: ServicesInLayoutPointTrade | null;
  readonly system: string | null;
  readonly systemId: string | null;
  readonly carries: string | null;
  readonly size: string | null;
  /** Depth behind the chosen host face to the nearest part of the service in the zone; null for box zones or cut-zone points. */
  readonly depthFromFace: Measure | null;
  /** Clear distance outside the zone boundary (`0` when passing through the zone); null for cut-zone points. */
  readonly clearFromFace: Measure | null;
  /** True when the service passes through the cut/core zone itself (`gap === 0`); false when only within `margin` or for cut-zone points. */
  readonly inCut: boolean;
  /** Whether this hit came from a linked reference model (always false while linked models are not read). */
  readonly linked: boolean;
  /** Panel circuits or feeders on this service. Model data only — never says a circuit is de-energized. */
  readonly circuits: readonly ServiceCircuit[];
}

/** Result of `checks.servicesInLayoutPoints`: directly accepted by `documents.exportModel` for `layout-points-csv`, `layout-points-dxf`, and `layout-points-landxml`. */
export interface ServicesInLayoutPointSet extends LayoutPointSet {
  readonly zone: ServicesInResult["zone"];
  readonly margin: Measure;
  readonly points: readonly ServicesInLayoutPoint[];
  /** The saved survey basis in words, or null when there is none (`basisProblem` says what to set). */
  readonly basis: string | null;
  readonly unit: "m" | "ft" | "ftUS" | null;
  readonly basisProblem?: string;
  /** Plain-word summary of `notChecked` items (for `LayoutPointSet` compatibility). */
  readonly skipped: readonly string[];
  /** Services near the zone whose bodies couldn't be read, carried straight from `checks.servicesIn`. */
  readonly notChecked: ServicesInResult["notChecked"];
  /** Safety note: modeled data only; confirm on site before cutting or coring; circuits may be live; linked models are not read. */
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
const LAYOUT_POINTS_OPTIONS = knownOptionKeys<ServicesInLayoutPointsOptions>({ includeZoneBounds: true, endpoints: true, prefix: true });

function fail(message: string, caller = "checks.servicesIn"): never {
  throw new ScriptBuildError(`${caller}: ${message}`);
}

function lengthMm(m: Measure | undefined, what: string, caller = "checks.servicesIn"): number {
  if (m?.kind !== "length" || !Number.isFinite(m.value)) fail(`give ${what} as a length (units.ft, units.mm).`, caller);
  return measureIn(m, "mm");
}

const ALL_KEYS = new Set([...WALL_KEYS, ...OPENING_KEYS, ...BOX_KEYS, ...FLOOR_KEYS, ...CEILING_KEYS]);
const ZONE_NAMES = ["wall", "opening", "box", "floor", "ceiling"] as const;
const BOUNDS_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>["box"]>({ min: true, max: true });
const POINT_KEYS = knownOptionKeys<Point3Spec>({ x: true, y: true, z: true });

function validateZoneOptions(spec: ServicesInSpec, caller = "checks.servicesIn"): void {
  if (!spec || typeof spec !== "object") fail("give a wall, an opening, a floor, a ceiling or a box.", caller);
  const named = ZONE_NAMES.filter((k) => k in spec);
  if (named.length !== 1) {
    assertKnownOptions(spec, ALL_KEYS, caller);
    fail("give exactly one of wall, opening, floor, ceiling or box.", caller);
  }
  const planRegion = (region: unknown) => {
    if (!region || typeof region !== "object") return;
    assertKnownOptions(region, PLAN_REGION_KEYS, `${caller} region`);
    for (const corner of ["from", "to"] as const) {
      const p = (region as Record<string, unknown>)[corner];
      if (p && typeof p === "object") assertKnownOptions(p, PLAN_POINT_KEYS, `${caller} region.${corner}`);
    }
  };
  if ("floor" in spec) {
    assertKnownOptions(spec, FLOOR_KEYS, caller);
    planRegion(spec.region);
    if (spec.openingAt && typeof spec.openingAt === "object") assertKnownOptions(spec.openingAt, PLAN_POINT_KEYS, `${caller} openingAt`);
  } else if ("ceiling" in spec) {
    assertKnownOptions(spec, CEILING_KEYS, caller);
    planRegion(spec.region);
  } else if ("box" in spec) {
    assertKnownOptions(spec, BOX_KEYS, caller);
    if (spec.box) {
      assertKnownOptions(spec.box, BOUNDS_KEYS, `${caller} box`);
      if (spec.box.min) assertKnownOptions(spec.box.min, POINT_KEYS, `${caller} box.min`);
      if (spec.box.max) assertKnownOptions(spec.box.max, POINT_KEYS, `${caller} box.max`);
    }
  } else if ("opening" in spec) {
    assertKnownOptions(spec, OPENING_KEYS, caller);
  } else {
    assertKnownOptions(spec, WALL_KEYS, caller);
    if (spec.region) assertKnownOptions(spec.region, REGION_KEYS, `${caller} region`);
  }
}

function toPlanRegionMm(region: ServicesInPlanRegion | undefined, caller: string): ServicesInZonePlanRegionMm | undefined {
  if (region === undefined) return undefined;
  if (!region || typeof region !== "object") fail("give region as { from, to }, two opposite plan corners.", caller);
  return {
    from: { x: lengthMm(region.from?.x, "region.from.x", caller), y: lengthMm(region.from?.y, "region.from.y", caller) },
    to: { x: lengthMm(region.to?.x, "region.to.x", caller), y: lengthMm(region.to?.y, "region.to.y", caller) },
  };
}

function toPoint3Mm(p: Point3Spec | undefined, what: string, caller: string): P3 {
  return {
    x: lengthMm(p?.x, `box.${what}.x`, caller),
    y: lengthMm(p?.y, `box.${what}.y`, caller),
    z: lengthMm(p?.z, `box.${what}.z`, caller),
  };
}

function toPlanPointMm(p: PlanPoint | undefined, what: string, caller: string): Vec2 {
  return { x: lengthMm(p?.x, `${what}.x`, caller), y: lengthMm(p?.y, `${what}.y`, caller) };
}

function toZoneSpec(spec: ServicesInSpec, caller = "checks.servicesIn"): ServicesInZoneSpec {
  const marginMm = spec.margin === undefined ? undefined : lengthMm(spec.margin, "margin", caller);
  if ("floor" in spec) {
    return {
      floor: spec.floor,
      ...(spec.face !== undefined ? { face: spec.face } : {}),
      ...(spec.region !== undefined ? { region: toPlanRegionMm(spec.region, caller) } : {}),
      ...(spec.openingAt !== undefined ? { openingAt: toPlanPointMm(spec.openingAt, "openingAt", caller) } : {}),
      ...(spec.behind !== undefined ? { behindMm: lengthMm(spec.behind, "behind", caller) } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("ceiling" in spec) {
    return {
      ceiling: spec.ceiling,
      ...(spec.region !== undefined ? { region: toPlanRegionMm(spec.region, caller) } : {}),
      ...(spec.above !== undefined ? { aboveMm: lengthMm(spec.above, "above", caller) } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("box" in spec) {
    return {
      box: { min: toPoint3Mm(spec.box?.min, "min", caller), max: toPoint3Mm(spec.box?.max, "max", caller) },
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
    if (!spec.region || typeof spec.region !== "object") fail("give region as { from, to, bottom, top }.", caller);
    region = {
      fromMm: lengthMm(spec.region.from, "region.from", caller),
      toMm: lengthMm(spec.region.to, "region.to", caller),
      bottomMm: lengthMm(spec.region.bottom, "region.bottom", caller),
      topMm: lengthMm(spec.region.top, "region.top", caller),
    };
  }
  return {
    wall: spec.wall,
    ...(spec.face !== undefined ? { face: spec.face } : {}),
    ...(region !== undefined ? { region } : {}),
    ...(spec.behind !== undefined ? { behindMm: lengthMm(spec.behind, "behind", caller) } : {}),
    ...(marginMm !== undefined ? { marginMm } : {}),
  };
}

const mmOut = (v: number): Measure => measure("length", v, "mm");
const xyzOut = (p: P3) => ({ x: mmOut(p.x), y: mmOut(p.y), z: mmOut(p.z) });
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const r4 = (v: number): number => Number(layoutCoordinateText(v));
const PREFIX_RE = /^[^\r\n,"]{1,16}$/;

function serviceCodeOf(item: ServiceInZoneItem): string {
  if (item.kind === "pipe") return "pipe";
  if (item.kind === "duct") return "duct";
  if (item.kind === "conduit") return "conduit";
  if (item.kind === "profile") return "cable_tray";
  if (item.element === "part") {
    if (
      item.kind === "electrical_device" ||
      item.kind === "electrical_equipment" ||
      item.kind === "lighting_fixture" ||
      item.circuits.length > 0
    ) {
      return "electrical_part";
    }
    if (item.kind === "plumbing_fixture" || item.kind === "plumbing_equipment") return "plumbing_part";
    if (item.kind === "hvac_equipment" || item.kind === "air_terminal" || item.kind === "mechanical_equipment") return "hvac_part";
    if (item.kind === "fire_protection" || item.kind === "fire_alarm") return "fire_part";
  }
  return "service";
}

function serviceTradeOf(model: ModelState, item: ServiceInZoneItem): ServicesInLayoutPointTrade {
  const sysEl = item.systemId ? model.elements[item.systemId] : undefined;
  const sysKind = sysEl?.kind === "mep_system" ? String(sysEl.systemKind) : "";
  // Alarm points have historically been laid out with fire protection, even
  // though the signal itself is an electrical service. Other has no owner.
  if (sysKind === "fire_alarm") return "fire_protection";
  const service = sysKind && sysKind !== "other" ? serviceById(sysKind) : null;
  if (service?.asSystem) {
    // Drawings fall back to mechanical for unknown disciplines. Layout
    // assignments must never send, for example, site utilities to HVAC.
    for (const discipline of [service.discipline, ...disciplineAncestors(service.discipline)]) {
      switch (discipline) {
        case "mechanical": return "hvac";
        case "plumbing": return "plumbing";
        case "electrical": return "electrical";
        case "fire_protection": return "fire_protection";
      }
    }
    return "other";
  }
  // Legacy files and items without a system can only supply a name or shape.
  if (
    item.kind === "conduit" ||
    item.kind === "profile" ||
    item.kind === "electrical_device" ||
    item.kind === "electrical_equipment" ||
    item.kind === "lighting_fixture" ||
    item.circuits.length > 0 ||
    /^(power|lighting|low_voltage|fire_alarm|communications|data|security|telecom)/.test(sysKind)
  ) {
    return "electrical";
  }
  if (item.kind === "fire_protection" || item.kind === "fire_alarm" || /^(fire_|sprinkler)/.test(sysKind)) {
    return "fire_protection";
  }
  if (
    item.kind === "duct" ||
    item.kind === "hvac_equipment" ||
    item.kind === "air_terminal" ||
    item.kind === "mechanical_equipment" ||
    /^(supply_air|return_air|exhaust_air|outside_air|hydronic|chilled_water|heating_water|condenser_water|condensate|refrigerant|steam)/.test(sysKind)
  ) {
    return "hvac";
  }
  if (item.kind === "pipe" || item.kind === "plumbing_fixture" || item.kind === "plumbing_equipment") {
    return "plumbing";
  }
  return "other";
}

function tradeShortPrefix(code: string): string {
  switch (code) {
    case "pipe": return "P";
    case "duct": return "D";
    case "conduit": return "C";
    case "cable_tray": return "CT";
    case "electrical_part": return "E";
    case "plumbing_part": return "PF";
    case "hvac_part": return "M";
    case "fire_part": return "FP";
    default: return "SVC";
  }
}

function sanitizePointStem(raw: string, maxLen: number): string {
  const cleaned = raw
    .replace(/[\r\n,"]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, maxLen).replace(/-+$/g, "");
}

function allocatePointName(used: Set<string>, rawStem: string, fallbackPrefix: string, suffix = ""): string {
  const maxTotal = 40;
  const stemLimit = Math.max(1, maxTotal - suffix.length);
  const stem = sanitizePointStem(rawStem, stemLimit) || fallbackPrefix;
  const candidate = `${stem}${suffix}`;
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  for (let n = 2; ; n++) {
    const tag = `-${n}`;
    const trimmed = stem.slice(0, Math.max(1, maxTotal - suffix.length - tag.length)).replace(/-+$/g, "") || fallbackPrefix;
    const next = `${trimmed}${tag}${suffix}`;
    if (!used.has(next)) {
      used.add(next);
      return next;
    }
  }
}

function rawServiceLabel(el: BimElement | undefined, item: ServiceInZoneItem, code: string, index: number): string {
  const pinned = storedLayoutPointName(el);
  if (pinned) return pinned;
  if (el?.kind === "part" && typeof el.mark === "string" && el.mark.trim()) return el.mark.trim();
  if (item.id.trim()) return item.id.trim();
  return `${tradeShortPrefix(code)}-${index + 1}`;
}

function validateLayoutPointsOptions(options: ServicesInLayoutPointsOptions | undefined): {
  readonly includeZoneBounds: boolean;
  readonly endpoints: boolean;
  readonly prefix: string | null;
} {
  const caller = "checks.servicesInLayoutPoints";
  if (options === undefined) return { includeZoneBounds: false, endpoints: false, prefix: null };
  if (!options || typeof options !== "object") fail("give options as an object ({ includeZoneBounds?, endpoints?, prefix? }).", caller);
  assertKnownOptions(options, LAYOUT_POINTS_OPTIONS, caller);
  if (options.includeZoneBounds !== undefined && typeof options.includeZoneBounds !== "boolean") {
    fail("includeZoneBounds must be true or false.", caller);
  }
  if (options.endpoints !== undefined && typeof options.endpoints !== "boolean") {
    fail("endpoints must be true or false.", caller);
  }
  let prefix: string | null = null;
  if (options.prefix !== undefined) {
    if (typeof options.prefix !== "string" || !PREFIX_RE.test(options.prefix.trim())) {
      fail("prefix must be 1 to 16 characters without commas, quotes or line breaks.", caller);
    }
    prefix = sanitizePointStem(options.prefix.trim(), 16);
    if (!prefix) fail("prefix must contain at least one usable character.", caller);
  }
  return {
    includeZoneBounds: options.includeZoneBounds ?? false,
    endpoints: options.endpoints ?? false,
    prefix,
  };
}

/** The services in a zone of the model as it is now, the script's own edits included. */
export function servicesIn(ctx: ScriptContext, spec: ServicesInSpec): ServicesInResult {
  validateZoneOptions(spec, "checks.servicesIn");
  return onCompleteWorking(ctx, "checks.servicesIn", (model: ModelState) => {
    try {
      const zoneSpec = toZoneSpec(spec, "checks.servicesIn");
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
      if (err instanceof ServicesInZoneError) fail(err.message, "checks.servicesIn");
      throw err;
    }
  });
}

/**
 * Hidden services in a cut/core zone as field layout points with `#2277` survey
 * site coordinates (`northing`, `easting`, `elevation`), directly exportable via
 * `documents.exportModel(ctx, { format: "layout-points-csv" | "layout-points-dxf" | "layout-points-landxml", points })`.
 * Reuses `servicesInZone` (single source of truth for hidden-service geometry & circuits)
 * and `layoutBasisOf` / `layoutPointToSite` (single source of truth for survey coordinates).
 * Refuses partial reads (`reads: { all: true }`), never guesses coordinates when no survey
 * basis is saved (`site: null` + `basisProblem`), and preserves `notChecked` and the live-circuit warning.
 */
export function servicesInLayoutPoints(
  ctx: ScriptContext,
  spec: ServicesInSpec,
  options?: ServicesInLayoutPointsOptions,
): ServicesInLayoutPointSet {
  const caller = "checks.servicesInLayoutPoints";
  const opts = validateLayoutPointsOptions(options);
  validateZoneOptions(spec, caller);
  return onCompleteWorking(ctx, caller, (model: ModelState) => {
    try {
      const zoneSpec = toZoneSpec(spec, caller);
      const result = servicesInZone(model, zoneSpec, { readShape: elementShape });
      const foundBasis = layoutBasisOf(model);
      const basis = "basis" in foundBasis ? foundBasis.basis : null;
      const usedNames = new Set<string>();
      const points: ServicesInLayoutPoint[] = [];

      const toSite = (p: P3): { readonly northing: number; readonly easting: number; readonly elevation: number } | null => {
        if (!basis) return null;
        const s = layoutPointToSite(basis, p);
        return { northing: r4(s.northing), easting: r4(s.easting), elevation: r4(s.elevation) };
      };

      const withPrefix = (label: string): string => (opts.prefix ? `${opts.prefix}-${label}` : label);

      result.items.forEach((item, index) => {
        const el = model.elements[item.id];
        const code = serviceCodeOf(item);
        const trade = serviceTradeOf(model, item);
        const stemRaw = withPrefix(rawServiceLabel(el, item, code, index));
        const fallback = tradeShortPrefix(code);
        const depthFromFace = item.depthFromFaceMm === null ? null : mmOut(item.depthFromFaceMm);
        const clearFromFace = mmOut(item.gapMm);
        const inCut = item.gapMm === 0;
        const baseMeta = {
          code,
          elementId: item.id,
          element: item.element,
          kind: item.kind,
          trade,
          system: item.system,
          systemId: item.systemId,
          carries: item.carries,
          size: item.size,
          depthFromFace,
          clearFromFace,
          inCut,
          linked: false,
          circuits: item.circuits,
        } as const;

        const baseName = allocatePointName(usedNames, stemRaw, fallback);
        const centerLocal = { x: r3(item.atMm.x), y: r3(item.atMm.y), z: r3(item.atMm.z) };
        points.push({
          name: baseName,
          local: centerLocal,
          model: xyzOut(centerLocal),
          site: toSite(centerLocal),
          role: "crossing",
          ...baseMeta,
        });

        if (opts.endpoints && item.endpointsMm) {
          const [startPt, endPt] = item.endpointsMm;
          const startLocal = { x: r3(startPt.x), y: r3(startPt.y), z: r3(startPt.z) };
          const endLocal = { x: r3(endPt.x), y: r3(endPt.y), z: r3(endPt.z) };
          points.push({
            name: allocatePointName(usedNames, baseName, fallback, "-S"),
            local: startLocal,
            model: xyzOut(startLocal),
            site: toSite(startLocal),
            role: "entry",
            ...baseMeta,
          });
          points.push({
            name: allocatePointName(usedNames, baseName, fallback, "-E"),
            local: endLocal,
            model: xyzOut(endLocal),
            site: toSite(endLocal),
            role: "exit",
            ...baseMeta,
          });
        }
      });

      if (opts.includeZoneBounds) {
        const zMin = result.zone.min;
        const zMax = result.zone.max;
        const midX = r3((zMin.x + zMax.x) / 2);
        const midY = r3((zMin.y + zMax.y) / 2);
        const midZ = r3((zMin.z + zMax.z) / 2);
        const isPlanarFace =
          result.zone.kind === "floor" || result.zone.kind === "floor_opening" || result.zone.kind === "ceiling";
        const zRef = isPlanarFace ? r3(result.zone.face === "top" ? zMax.z : zMin.z) : midZ;

        const zoneMeta = {
          code: "cut_zone",
          elementId: null,
          element: null,
          kind: null,
          trade: null,
          system: null,
          systemId: null,
          carries: null,
          size: null,
          depthFromFace: null,
          clearFromFace: null,
          inCut: false,
          linked: false,
          circuits: [] as readonly ServiceCircuit[],
        } as const;

        const pushZonePoint = (tag: string, role: "zone_center" | "zone_bound", pt: P3) => {
          const local = { x: r3(pt.x), y: r3(pt.y), z: r3(pt.z) };
          points.push({
            name: allocatePointName(usedNames, withPrefix(tag), "ZONE"),
            local,
            model: xyzOut(local),
            site: toSite(local),
            role,
            ...zoneMeta,
          });
        };

        pushZonePoint("ZONE-CTR", "zone_center", { x: midX, y: midY, z: zRef });
        if (isPlanarFace) {
          pushZonePoint("ZONE-C1", "zone_bound", { x: zMin.x, y: zMin.y, z: zRef });
          pushZonePoint("ZONE-C2", "zone_bound", { x: zMax.x, y: zMin.y, z: zRef });
          pushZonePoint("ZONE-C3", "zone_bound", { x: zMax.x, y: zMax.y, z: zRef });
          pushZonePoint("ZONE-C4", "zone_bound", { x: zMin.x, y: zMax.y, z: zRef });
        } else {
          pushZonePoint("ZONE-MIN", "zone_bound", zMin);
          pushZonePoint("ZONE-MAX", "zone_bound", zMax);
        }
      }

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
        points,
        basis: basis ? describeLayoutBasis(basis) : null,
        unit: basis?.linearUnit ?? null,
        ...("problem" in foundBasis ? { basisProblem: foundBasis.problem } : {}),
        skipped: result.notChecked.map((n) => `${n.id} (${n.element}): ${n.reason}`),
        notChecked: result.notChecked,
        note: result.note,
      };
    } catch (err) {
      if (err instanceof ServicesInZoneError) fail(err.message, caller);
      throw err;
    }
  });
}
