// SPDX-License-Identifier: Apache-2.0
import { HOST_VOID_POINT } from "../hosting/contract";
import { activePackSet } from "../packs/scope";
import { areaHolesProblem } from "../placement/area-holes";
import { surfaceBoundPlacement } from "../placement/surface-bind";
import { hostedIds } from "../qto/hosted";
import type { BimElement, Slab, Wall } from "../types";
import { surfaceFaceRow } from "./faces";
import { measureWallSurface, NO_JUNCTION, type JunctionClearance, type WallJunctionWitness } from "./wall-junction-clearance";

export interface FloorJunctionWitness extends WallJunctionWitness {
  readonly wallBaseMm: number;
}
export type FloorJunctionClearance = JunctionClearance<FloorJunctionWitness>;
export interface WallTopSlabWitness extends WallJunctionWitness {
  readonly wallTopMm: number;
}
export type WallTopSlabClearance = JunctionClearance<WallTopSlabWitness>;
type Elements = Readonly<Record<string, BimElement>>;

/** Registered kinds whose hosted elements can cut a native slab. */
export function slabCutKinds(): readonly string[] {
  const set = activePackSet();
  return set.memo("kernel.slab-cut-kinds", () => set.items(HOST_VOID_POINT).filter(row => row.hostKinds.includes("slab")).map(row => row.kind));
}

function hasPotentialHostedCut(elements: Elements, slab: Slab): boolean {
  const kinds = slabCutKinds();
  // A cutter can consult other model records. Its declared host and kind are available even in a scoped read.
  return kinds.length > 0 && hostedIds(elements, slab.id).some(id => {
    const child = elements[id];
    return child && kinds.includes(child.kind);
  });
}

// Validate the immutable authored material domain once; host cuts are revision-dependent.
const validHoles = new WeakMap<Slab, boolean>();
function hasValidHoles(slab: Slab): boolean {
  const holes = slab.placement?.kind === "area" ? slab.placement.holes : undefined;
  if (!holes?.length) return true;
  const cached = validHoles.get(slab);
  if (cached !== undefined) return cached;
  const valid = areaHolesProblem(slab.outline, holes) === null;
  validHoles.set(slab, valid);
  return valid;
}

/** The native face provider describes horizontal slabs whose top is on their level.
 * A registered cutter attached to the slab leaves its material domain unknown.
 */
function namedSlabSurface(elements: Elements, wall: Wall, slab: BimElement, end: "baseSurface" | "topSurface") {
  const placement = surfaceBoundPlacement(wall);
  const binding = placement?.[end];
  const target = end === "baseSurface" ? "floor" : "structure";
  if (slab.kind !== "slab" || binding?.to !== target || binding.elementId !== slab.id) return null;
  if (!placement || elements[placement.levelId]?.kind !== "level") return null;
  const p = slab.placement;
  if (p && (p.kind !== "area" || elements[p.levelId]?.kind !== "level" || p.slope ||
            (p.offsetMm ?? 0) !== 0 || (p.vertical ?? "top") !== "top")) return null;
  if (!Number.isFinite(slab.thickness) || slab.thickness <= 0 || !hasValidHoles(slab) || hasPotentialHostedCut(elements, slab)) return null;
  const row = surfaceFaceRow(slab.kind);
  const outline = row?.footprint(slab, elements);
  const face = binding.face ?? (target === "floor" ? "top" : "underside");
  const elevation = row?.faceAt(slab, elements, wall.start)?.[face];
  if (!outline || elevation === undefined || !Number.isFinite(elevation)) return null;
  return {
    outline, holes: p?.holes, offsetMm: binding.offsetMm ?? 0,
    facets: () => [outline], faceAt: () => elevation,
  };
}

/** Compare a stored wall base to its named slab over the slab's solid material. */
export function measureFloorJunctionClearance(elements: Elements, wall: Wall, slab: BimElement): FloorJunctionClearance {
  const surface = namedSlabSurface(elements, wall, slab, "baseSurface");
  if (!surface) return NO_JUNCTION;
  return measureWallSurface(elements, wall, surface, "baseMm", (at, wallBaseMm) => ({ ...at, wallBaseMm }));
}

/** Compare a stored wall top to the bound face of its named overhead slab over solid material. */
export function measureWallTopSlabClearance(elements: Elements, wall: Wall, slab: BimElement): WallTopSlabClearance {
  const surface = namedSlabSurface(elements, wall, slab, "topSurface");
  if (!surface) return NO_JUNCTION;
  return measureWallSurface(elements, wall, surface, "topMm", (at, wallTopMm) => ({ ...at, wallTopMm }));
}
