import { canonicalJson } from "../canonical";
import { UNIT_SYSTEMS, lengthText, unitSystemOf } from "../display-units";
import type { ElementCommand } from "../elements/commands";
import { levelCandidates, ownLevelId } from "../fields/providers/level-room";
import { isIfcGuid } from "../ifc-ids";
import { hostedIds } from "../qto/hosted";
import { elementValues, elementsOfKind, isLiveElement } from "../store";
import type { BimElement, ElementId, Level, ModelState } from "../types";

/**
 * Shared types, safety guards, and fingerprinting for reviewed single-element
 * placement repair of imported walls and slabs (#2339). Kept in its own leaf
 * module so `wall-base-repair.ts` and `slab-top-repair.ts` never form an
 * import cycle with `placement-repair.ts`.
 */

/** Maximum elevation shift (mm) offered for a single reviewed import placement repair (1 m). */
export const IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM = 1000;

/** Offsets smaller than this (mm) are treated as already seated on the target elevation. */
export const IMPORT_PLACEMENT_REPAIR_MIN_DELTA_MM = 0.5;

export type ImportPlacementRepairField = "wall_base" | "slab_top";
export type ImportPlacementRepairCommand = Extract<ElementCommand, { readonly type: "set_element_placement" }>;

export interface ImportPlacementRepairOptions {
  /** Desired offset from the element's level, mm. Defaults to 0 (level elevation). Mutually exclusive with `targetElevationMm`. */
  readonly targetOffsetMm?: number;
  /** Desired absolute elevation in model coordinates, mm. Mutually exclusive with `targetOffsetMm`. */
  readonly targetElevationMm?: number;
  /** Safety cap on |deltaMm|, mm. Defaults to `IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM` (1000 mm). */
  readonly maxDeltaMm?: number;
  /** Set to `false` when the source IFC file's length units were unknown; refuses repair. */
  readonly unitsKnown?: boolean;
}

/** Exact branch and element state captured at preview time so apply can reject stale previews. */
export interface ImportPlacementRepairBasis {
  readonly modelId: string;
  readonly baseRevision: number;
  readonly elementId: ElementId;
  readonly field: ImportPlacementRepairField;
  readonly levelId: ElementId;
  readonly levelElevationMm: number;
  readonly elementFingerprint: string;
}

export interface ImportPlacementRepairProposed {
  readonly status: "proposed";
  readonly field: ImportPlacementRepairField;
  readonly elementId: ElementId;
  readonly ifcGlobalId: string;
  readonly levelId: ElementId;
  readonly levelName: string;
  readonly currentOffsetMm: number;
  readonly targetOffsetMm: number;
  readonly currentElevationMm: number;
  readonly targetElevationMm: number;
  readonly deltaMm: number;
  readonly maxDeltaMm: number;
  readonly command: ImportPlacementRepairCommand;
  readonly basis: ImportPlacementRepairBasis;
  readonly summary: string;
}

export interface ImportPlacementRepairNotOffered {
  readonly status: "not_offered";
  readonly field: ImportPlacementRepairField;
  readonly elementId: ElementId;
  readonly ifcGlobalId: string | null;
  readonly reason: string;
  readonly currentOffsetMm?: number;
  readonly targetOffsetMm?: number;
  readonly currentElevationMm?: number;
  readonly targetElevationMm?: number;
  readonly deltaMm?: number;
}

export type ImportPlacementRepairPreview = ImportPlacementRepairProposed | ImportPlacementRepairNotOffered;

export type PlacementRepairVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/** Round millimetres cleanly to avoid floating-point noise below 1e-6 mm. */
export function roundRepairMm(value: number): number {
  const rounded = Number(value.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Format a signed or unsigned elevation/delta for human-readable refusals and summaries in the model's units. */
export function repairLength(mm: number, model: ModelState): string {
  const units = unitSystemOf(model);
  return mm < 0 ? `-${lengthText(Math.abs(mm), units)}` : lengthText(mm, units);
}

/** Resolve one unambiguous live level for an element (explicit id or unique name match). */
export function resolveRepairLevel(elements: ModelState["elements"], el: BimElement): Level | null {
  const id = ownLevelId(el);
  if (id) {
    const level = elements[id];
    return level?.kind === "level" && isLiveElement(level) ? level : null;
  }
  const name = el.partition?.level ?? "";
  if (!name) return null;
  const matches = levelCandidates(elements, name).filter(isLiveElement);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** WeakMap cache of placed parts hosted on any element (`wall_face`, `slab`, or `element` host). */
const partHostCache = new WeakMap<object, ReadonlyMap<string, readonly ElementId[]>>();

/** Live part ids mounted or standing on `elementId`, in sorted id order (O(1) amortized per model revision). */
export function hostedPartsForElement(elements: ModelState["elements"], elementId: string): readonly ElementId[] {
  let index = partHostCache.get(elements);
  if (!index) {
    const byHost = new Map<string, ElementId[]>();
    for (const part of elementsOfKind(elements, "part")) {
      if (!isLiveElement(part) || part.planned !== undefined) continue;
      const host = part.host;
      if (!host) continue;
      if (host.kind === "wall_face" || host.kind === "slab" || host.kind === "element") {
        const list = byHost.get(host.elementId);
        if (list) list.push(part.id);
        else byHost.set(host.elementId, [part.id]);
      }
    }
    for (const list of byHost.values()) list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    index = byHost;
    partHostCache.set(elements, index);
  }
  return index.get(elementId) ?? [];
}

/** Live ids of any hosted openings/voids or mounted/standing parts attached to `elementId`. */
export function hostedDependentsOf(elements: ModelState["elements"], elementId: ElementId): readonly string[] {
  const direct = hostedIds(elements, elementId).filter((id) => {
    const el = elements[id];
    return el !== undefined && isLiveElement(el);
  });
  const parts = hostedPartsForElement(elements, elementId);
  if (direct.length === 0 && parts.length === 0) return [];
  return [...new Set([...direct, ...parts])].sort();
}

/** Check whether any live wall binds its top or base surface directly to `slabId`. */
export function wallsBoundToSlab(elements: ModelState["elements"], slabId: ElementId): readonly ElementId[] {
  const bound: ElementId[] = [];
  for (const el of elementValues(elements)) {
    if (el.kind !== "wall" || !isLiveElement(el)) continue;
    const p = el.placement;
    if (p?.kind !== "line") continue;
    if (p.baseSurface?.elementId === slabId || p.topSurface?.elementId === slabId) bound.push(el.id);
  }
  return bound.sort();
}

/** Verify the model does not carry an unknown unit system and the caller did not mark source units unknown. */
export function repairUnitsProblem(model: ModelState, options?: ImportPlacementRepairOptions): string | null {
  if (options?.unitsKnown === false) {
    return "The source IFC file's length units are unknown, so a placement repair cannot be offered.";
  }
  const unitSystem = model.settings?.unitSystem;
  if (unitSystem !== undefined && (typeof unitSystem !== "string" || !(UNIT_SYSTEMS as readonly string[]).includes(unitSystem))) {
    return "This model's unit system is unknown, so a placement repair cannot be offered.";
  }
  return null;
}

/** Resolve requested target offset/elevation and cap from options, failing closed on invalid inputs. */
export function resolveRepairTarget(
  model: ModelState,
  levelElevationMm: number,
  options?: ImportPlacementRepairOptions,
): { readonly ok: true; readonly targetOffsetMm: number; readonly targetElevationMm: number; readonly maxDeltaMm: number } | { readonly ok: false; readonly reason: string } {
  if (!Number.isFinite(levelElevationMm)) {
    return { ok: false, reason: "The element's level elevation is not a finite number." };
  }
  if (options?.targetOffsetMm !== undefined && options?.targetElevationMm !== undefined) {
    return { ok: false, reason: "Specify either targetOffsetMm or targetElevationMm, not both." };
  }
  const maxDeltaMm = options?.maxDeltaMm ?? IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM;
  if (typeof maxDeltaMm !== "number" || !Number.isFinite(maxDeltaMm) || maxDeltaMm <= 0 || maxDeltaMm > IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM) {
    return {
      ok: false,
      reason: `maxDeltaMm must be a positive length up to ${lengthText(IMPORT_PLACEMENT_REPAIR_MAX_DELTA_MM, unitSystemOf(model))}.`,
    };
  }
  if (options?.targetOffsetMm !== undefined) {
    if (typeof options.targetOffsetMm !== "number" || !Number.isFinite(options.targetOffsetMm)) {
      return { ok: false, reason: "targetOffsetMm must be a finite number." };
    }
    const targetOffsetMm = roundRepairMm(options.targetOffsetMm);
    return { ok: true, targetOffsetMm, targetElevationMm: roundRepairMm(levelElevationMm + targetOffsetMm), maxDeltaMm };
  }
  if (options?.targetElevationMm !== undefined) {
    if (typeof options.targetElevationMm !== "number" || !Number.isFinite(options.targetElevationMm)) {
      return { ok: false, reason: "targetElevationMm must be a finite number." };
    }
    const targetElevationMm = roundRepairMm(options.targetElevationMm);
    return { ok: true, targetOffsetMm: roundRepairMm(targetElevationMm - levelElevationMm), targetElevationMm, maxDeltaMm };
  }
  return { ok: true, targetOffsetMm: 0, targetElevationMm: roundRepairMm(levelElevationMm), maxDeltaMm };
}

/** Verify an element came from an IFC import with a valid GlobalId. */
export function importedIfcGlobalId(el: BimElement): string | null {
  const provenance = "provenance" in el ? el.provenance : undefined;
  if (!provenance?.source || !isIfcGuid(provenance.ifcGlobalId)) return null;
  return provenance.ifcGlobalId;
}

/** FNV-1a 64-bit fingerprint in base36, matching `kept-sets.ts`. */
function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193 + 0x100);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

/**
 * Deterministic fingerprint of one element, its resolved level, and its hosted
 * dependents at preview time. Any change to the element, its level elevation,
 * or its hosted openings/parts invalidates the preview.
 */
export function placementRepairFingerprint(model: ModelState, elementId: ElementId): string | null {
  const el = model.elements[elementId];
  if (!el || !isLiveElement(el)) return null;
  const level = resolveRepairLevel(model.elements, el);
  const hosted = hostedDependentsOf(model.elements, elementId);
  const boundWalls = el.kind === "slab" ? wallsBoundToSlab(model.elements, elementId) : [];
  return hash64(canonicalJson({
    element: el,
    level: level ? { id: level.id, name: level.name, elevationMm: level.elevationMm } : null,
    hosted,
    boundWalls,
  }));
}
