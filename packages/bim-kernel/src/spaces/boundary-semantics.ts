// SPDX-License-Identifier: Apache-2.0

import type { BimElement, ElementId } from "../types";
import type { Space } from "./types";

/**
 * Spatial boundary-condition overrides and space-role primitives
 * (permitzip/mutinybim#854).
 *
 * Pure, discipline-neutral primitives for:
 * - explicit per-edge or per-element boundary overrides (`exterior`,
 *   `adiabatic`, `air_boundary`, `interior_virtual`) so open-end boundaries do
 *   not silently degrade to outdoor exposure;
 * - space spatial roles (`occupied`, `void_open_to_below`, `plenum`, `shaft`,
 *   `unconditioned`) so multi-story open-to-below volumes link vertically as
 *   inter-level `air_boundary` openings and exclude their void plan area from
 *   occupied floor-area rollups.
 *
 * All values live in `Space.values` using canonical `ParamValue` scalars so
 * existing models open identically with zero wire-format breakage.
 */

// ---------------------------------------------------------------- constants & keys

/** Allowed explicit boundary-condition overrides for a space edge or bounding element. */
export const BOUNDARY_CONDITION_OVERRIDES = [
  "exterior",
  "adiabatic",
  "air_boundary",
  "interior_virtual",
] as const;

export type BoundaryConditionOverride = (typeof BOUNDARY_CONDITION_OVERRIDES)[number];

const BOUNDARY_CONDITION_OVERRIDE_SET: ReadonlySet<string> = new Set(BOUNDARY_CONDITION_OVERRIDES);

/** Allowed spatial roles for a `Space` element. */
export const SPACE_ROLES = [
  "occupied",
  "void_open_to_below",
  "plenum",
  "shaft",
  "unconditioned",
] as const;

export type SpaceRole = (typeof SPACE_ROLES)[number];

const SPACE_ROLE_SET: ReadonlySet<string> = new Set(SPACE_ROLES);

/** Canonical `Space.values` key storing the space's `SpaceRole` (defaults to `"occupied"`). */
export const SPACE_ROLE_KEY = "space.role";

/**
 * Canonical `Space.values` key storing a JSON-encoded map of edge boundary
 * overrides (`Record<string, BoundaryConditionOverride>`), keyed by outline
 * edge index (`"0"`, `"1"`, ...) or bounding segment / element id.
 */
export const SPACE_EDGE_BOUNDARIES_KEY = "space.edge_boundaries";

/**
 * Prefix for flat per-edge `Space.values` overrides
 * (`"space.edge_boundary.<edgeIndex|segmentId>"`). Takes precedence over
 * `SPACE_EDGE_BOUNDARIES_KEY` for the same key.
 */
export const SPACE_EDGE_BOUNDARY_PREFIX = "space.edge_boundary.";

/**
 * Optional `values` key on a bounding element (e.g. a wall) declaring a default
 * `BoundaryConditionOverride` for edges hosted by that element when the space
 * itself does not override that edge.
 */
export const ELEMENT_BOUNDARY_CONDITION_KEY = "boundary.condition";

/** Minimum horizontal overlap area (m²) required to pair a vertical void opening. */
export const MIN_VOID_OVERLAP_AREA_M2 = 0.01;

// ---------------------------------------------------------------- type guards & space roles

/** Narrow an arbitrary value to `BoundaryConditionOverride`. */
export function isBoundaryConditionOverride(value: unknown): value is BoundaryConditionOverride {
  return typeof value === "string" && BOUNDARY_CONDITION_OVERRIDE_SET.has(value);
}

/** Narrow an arbitrary value to `SpaceRole`. */
export function isSpaceRole(value: unknown): value is SpaceRole {
  return typeof value === "string" && SPACE_ROLE_SET.has(value);
}

/**
 * Resolve a space's `SpaceRole` from `space.values["space.role"]`.
 * Always defaults to `"occupied"` when unset or unrecognized.
 */
export function spaceRoleOf(space: Pick<Space, "values"> | undefined): SpaceRole {
  const raw = space?.values?.[SPACE_ROLE_KEY];
  return isSpaceRole(raw) ? raw : "occupied";
}

/** True when `space` represents a multi-story open-to-below air void. */
export function isAirVoidSpace(space: Pick<Space, "values"> | undefined): boolean {
  return spaceRoleOf(space) === "void_open_to_below";
}

/** True when `space` carries the default `"occupied"` spatial role. */
export function isOccupiedSpace(space: Pick<Space, "values"> | undefined): boolean {
  return spaceRoleOf(space) === "occupied";
}

/** True when a space role contributes to occupied floor-area rollups. */
export function countsTowardOccupiedFloorArea(role: SpaceRole): boolean {
  return role === "occupied";
}

/** True when a space role has a physical floor plane (excludes `void_open_to_below`). */
export function countsTowardFloorArea(role: SpaceRole): boolean {
  return role !== "void_open_to_below";
}

// ---------------------------------------------------------------- edge boundary overrides

/** Build the flat `Space.values` key for a single edge index or segment id. */
export function edgeBoundaryValueKey(edgeKey: number | string): string {
  return `${SPACE_EDGE_BOUNDARY_PREFIX}${edgeKey}`;
}

/**
 * Parse all authored edge boundary overrides on `space` into a deterministic
 * key → `BoundaryConditionOverride` map. Reads both the JSON-encoded
 * `space.edge_boundaries` entry and flat `space.edge_boundary.<key>` entries
 * (flat keys take precedence over map entries for the same key).
 */
export function parseEdgeBoundaryOverrides(
  space: Pick<Space, "values"> | undefined,
): ReadonlyMap<string, BoundaryConditionOverride> {
  const out = new Map<string, BoundaryConditionOverride>();
  const values = space?.values;
  if (!values) return out;

  const rawMap = values[SPACE_EDGE_BOUNDARIES_KEY];
  if (typeof rawMap === "string" && rawMap.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawMap);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (isBoundaryConditionOverride(v)) out.set(k, v);
        }
      }
    } catch {
      // Ignore malformed override text so extraction never throws on user input.
    }
  } else if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      if (isBoundaryConditionOverride(v)) out.set(k, v);
    }
  }

  for (const [k, v] of Object.entries(values)) {
    if (!k.startsWith(SPACE_EDGE_BOUNDARY_PREFIX)) continue;
    const edgeKey = k.slice(SPACE_EDGE_BOUNDARY_PREFIX.length);
    if (edgeKey.length > 0 && isBoundaryConditionOverride(v)) {
      out.set(edgeKey, v);
    }
  }

  return out;
}

/**
 * Deterministically encode an edge-override map or record into a canonical JSON
 * string suitable for storing in `Space.values[SPACE_EDGE_BOUNDARIES_KEY]`.
 */
export function encodeEdgeBoundaryOverrides(
  overrides: Readonly<Record<string, BoundaryConditionOverride>> | ReadonlyMap<string, BoundaryConditionOverride>,
): string {
  const entries: Array<readonly [string, BoundaryConditionOverride]> = [];
  if (overrides instanceof Map) {
    for (const [k, v] of overrides.entries()) {
      if (isBoundaryConditionOverride(v)) entries.push([k, v]);
    }
  } else {
    for (const [k, v] of Object.entries(overrides)) {
      if (isBoundaryConditionOverride(v)) entries.push([k, v]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sorted: Record<string, BoundaryConditionOverride> = {};
  for (const [k, v] of entries) sorted[k] = v;
  return JSON.stringify(sorted);
}

export interface ResolveEdgeBoundaryOptions {
  /** Optional bounding element or segment identifier checked before the numeric edge index. */
  readonly segmentId?: string;
  /** Optional bounding element whose `values["boundary.condition"]` acts as a fallback override. */
  readonly host?: BimElement;
  /** Optional pre-parsed override map from `parseEdgeBoundaryOverrides(space)` to avoid re-parsing per edge. */
  readonly parsedOverrides?: ReadonlyMap<string, BoundaryConditionOverride>;
}

/**
 * Resolve the explicit `BoundaryConditionOverride` for edge `edgeIndex` of `space`.
 *
 * Precedence:
 * 1. Space override keyed by `opts.segmentId` (or `opts.host.id`)
 * 2. Space override keyed by `String(edgeIndex)`
 * 3. Bounding element's `values["boundary.condition"]`
 *
 * Returns `undefined` when no explicit override applies.
 */
export function resolveEdgeBoundaryOverride(
  space: Pick<Space, "values"> | undefined,
  edgeIndex: number,
  opts?: ResolveEdgeBoundaryOptions,
): BoundaryConditionOverride | undefined {
  const overrides = opts?.parsedOverrides ?? parseEdgeBoundaryOverrides(space);
  const segId = opts?.segmentId ?? opts?.host?.id;
  if (segId !== undefined) {
    const bySeg = overrides.get(segId);
    if (bySeg !== undefined) return bySeg;
  }
  if (Number.isInteger(edgeIndex) && edgeIndex >= 0) {
    const byIdx = overrides.get(String(edgeIndex));
    if (byIdx !== undefined) return byIdx;
  }
  const host = opts?.host;
  if (host && "values" in host && host.values) {
    const hostCond = (host.values as Readonly<Record<string, unknown>>)[ELEMENT_BOUNDARY_CONDITION_KEY];
    if (isBoundaryConditionOverride(hostCond)) return hostCond;
  }
  return undefined;
}

// ---------------------------------------------------------------- wall boundary classification

export type WallEdgeAdjacency =
  | { readonly kind: "outside" }
  | { readonly kind: "adiabatic" }
  | { readonly kind: "surface"; readonly adjacentSpaceId: ElementId }
  | { readonly kind: "air_boundary"; readonly adjacentSpaceId?: ElementId };

export type WallEdgeCategory = "exterior_wall" | "interior_wall" | "air_wall";

export interface ResolvedWallBoundary {
  readonly category: WallEdgeCategory;
  readonly adjacency: WallEdgeAdjacency;
  readonly virtual: boolean;
  readonly boundaryOverride?: BoundaryConditionOverride;
}

/**
 * Classify a vertical perimeter edge's surface category and adjacency given the
 * geometrically inferred adjacency, whether the edge is hosted by a virtual
 * separator, and any explicit `BoundaryConditionOverride`.
 *
 * Without an override, preserves the exact default classification. With an
 * `"adiabatic"`, `"air_boundary"`, or `"interior_virtual"` override, open-end
 * edges never degrade to `"outside"` / `"exterior_wall"`.
 */
export function resolveWallEdgeBoundary(
  inferredAdjacency: WallEdgeAdjacency,
  isSeparator: boolean,
  override: BoundaryConditionOverride | undefined,
): ResolvedWallBoundary {
  if (override === undefined) {
    const category: WallEdgeCategory = isSeparator
      ? "air_wall"
      : inferredAdjacency.kind === "surface"
        ? "interior_wall"
        : inferredAdjacency.kind === "air_boundary"
          ? "air_wall"
          : inferredAdjacency.kind === "adiabatic"
            ? "interior_wall"
            : "exterior_wall";
    return {
      category,
      adjacency: inferredAdjacency,
      virtual: isSeparator || inferredAdjacency.kind === "air_boundary",
    };
  }

  const neighborId =
    inferredAdjacency.kind === "surface" || inferredAdjacency.kind === "air_boundary"
      ? inferredAdjacency.adjacentSpaceId
      : undefined;

  switch (override) {
    case "exterior":
      return {
        category: "exterior_wall",
        adjacency: { kind: "outside" },
        virtual: false,
        boundaryOverride: "exterior",
      };
    case "adiabatic":
      return {
        category: isSeparator ? "air_wall" : "interior_wall",
        adjacency: { kind: "adiabatic" },
        virtual: isSeparator,
        boundaryOverride: "adiabatic",
      };
    case "air_boundary":
      return {
        category: "air_wall",
        adjacency: neighborId !== undefined ? { kind: "air_boundary", adjacentSpaceId: neighborId } : { kind: "air_boundary" },
        virtual: true,
        boundaryOverride: "air_boundary",
      };
    case "interior_virtual":
      return {
        category: "air_wall",
        adjacency: neighborId !== undefined ? { kind: "air_boundary", adjacentSpaceId: neighborId } : { kind: "adiabatic" },
        virtual: true,
        boundaryOverride: "interior_virtual",
      };
  }
}

// ---------------------------------------------------------------- vertical void pairing & floor area rollup

/**
 * Paired vertical opening link between an upper `void_open_to_below` space and
 * the space directly beneath it.
 */
export interface VerticalVoidLink {
  readonly upperSpaceId: ElementId;
  readonly lowerSpaceId: ElementId;
  readonly overlapAreaM2: number;
  readonly upperSurfaceAdjacency: { readonly kind: "air_boundary"; readonly adjacentSpaceId: ElementId };
  readonly lowerSurfaceAdjacency: { readonly kind: "air_boundary"; readonly adjacentSpaceId: ElementId };
  readonly boundaryOverride: "air_boundary";
}

/**
 * Pair a `void_open_to_below` upper space with a distinct space directly below
 * it across a shared horizontal opening of area `overlapAreaM2`.
 *
 * Returns `null` when `upperSpace` is not a `void_open_to_below` void, when
 * either space is missing or identical, or when `overlapAreaM2` is below
 * `MIN_VOID_OVERLAP_AREA_M2`.
 */
export function pairVerticalVoidBoundary(
  upperSpace: Pick<Space, "id" | "values"> | undefined,
  lowerSpace: Pick<Space, "id" | "values"> | undefined,
  overlapAreaM2: number,
): VerticalVoidLink | null {
  if (!upperSpace || !lowerSpace) return null;
  if (upperSpace.id === lowerSpace.id) return null;
  if (!isAirVoidSpace(upperSpace)) return null;
  if (!Number.isFinite(overlapAreaM2) || overlapAreaM2 < MIN_VOID_OVERLAP_AREA_M2) return null;
  return {
    upperSpaceId: upperSpace.id,
    lowerSpaceId: lowerSpace.id,
    overlapAreaM2,
    upperSurfaceAdjacency: { kind: "air_boundary", adjacentSpaceId: lowerSpace.id },
    lowerSurfaceAdjacency: { kind: "air_boundary", adjacentSpaceId: upperSpace.id },
    boundaryOverride: "air_boundary",
  };
}

export interface SpaceAreaRollupInput {
  readonly spaceRole: SpaceRole;
  /** Physical floor area of the space (0 for `void_open_to_below`). */
  readonly floorAreaM2: number;
  /** Excluded void opening plan area (positive only for `void_open_to_below`). */
  readonly excludedVoidAreaM2: number;
}

export interface SpaceFloorAreaRollup {
  /** Sum of physical floor areas across non-void spaces (m²). */
  readonly floorAreaM2: number;
  /** Sum of floor areas across `occupied` spaces only (m²). */
  readonly occupiedFloorAreaM2: number;
  /** Sum of plan opening areas excluded from floor-area rollups for `void_open_to_below` spaces (m²). */
  readonly excludedVoidAreaM2: number;
}

/**
 * Aggregate physical floor area, occupied floor area, and excluded void opening
 * area across a set of spaces.
 */
export function rollupSpaceFloorAreas(entries: readonly SpaceAreaRollupInput[]): SpaceFloorAreaRollup {
  let floorAreaM2 = 0;
  let occupiedFloorAreaM2 = 0;
  let excludedVoidAreaM2 = 0;
  for (const e of entries) {
    if (countsTowardFloorArea(e.spaceRole)) {
      floorAreaM2 += e.floorAreaM2;
      if (countsTowardOccupiedFloorArea(e.spaceRole)) {
        occupiedFloorAreaM2 += e.floorAreaM2;
      }
    }
    excludedVoidAreaM2 += e.excludedVoidAreaM2;
  }
  return { floorAreaM2, occupiedFloorAreaM2, excludedVoidAreaM2 };
}
