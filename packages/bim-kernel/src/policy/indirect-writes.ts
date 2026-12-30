// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from "../canonical";
import { ELEMENT_CORE_KINDS, isCoreElement } from "../elements/feature";
import { stationAxisMoved } from "../geometry";
import { anchorOfElement, anchorSources } from "../placement/anchor";
import { elementsOfKind, isLiveElement, recordsOfKinds } from "../store";
import { asElementId, type BimElement, type ElementId, type ElementKind, type Level, type ModelState } from "../types";

/**
 * Leaf module for discovering indirect writes to existing elements from a
 * command's directly touched records. Kept free of higher-layer imports so
 * both `elements/lock.ts` and `organization/rules.ts` can call it without
 * creating runtime import cycles.
 */

export type IndirectWriteVia = "part_type" | "element_type" | "level" | "system" | "host";

export interface IndirectWrite {
  readonly protectedElementId: ElementId;
  readonly triggerElementId: ElementId;
  readonly via: IndirectWriteVia;
  readonly detail: string;
}

const LEVEL_HOSTED_KINDS: readonly ElementKind[] = [
  "part",
  "run_segment",
  "run_fitting",
  "wall",
  "slab",
  "opening",
  "room",
  "space",
  "column",
  "beam",
  "component",
];

const HOST_CAPABLE_KINDS: ReadonlySet<string> = new Set([
  "wall",
  "slab",
  "beam",
  "column",
  "part",
  "component",
  "run_segment",
  "grid",
  "space",
  "room",
]);

function samePoint(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): boolean {
  return a.x === b.x && a.y === b.y;
}

function samePoint3(
  a: { readonly x: number; readonly y: number; readonly z: number },
  b: { readonly x: number; readonly y: number; readonly z: number },
): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

/** True when a host record was removed or its geometry/placement/level changed in a way that affects hosted elements. */
function hostGeometryChanged(before: BimElement, after: BimElement | undefined): boolean {
  if (!after || after.kind !== before.kind) return true;
  if ("deleted" in after && (after as { readonly deleted?: boolean }).deleted === true) return true;
  switch (before.kind) {
    case "wall": {
      const b = after as typeof before;
      return !samePoint(before.start, b.start) || !samePoint(before.end, b.end)
        || before.thickness !== b.thickness || before.height !== b.height
        || before.placement !== b.placement || before.partition?.level !== b.partition?.level;
    }
    case "slab": {
      const b = after as typeof before;
      return before.outline !== b.outline || before.thickness !== b.thickness
        || before.placement !== b.placement || before.partition?.level !== b.partition?.level;
    }
    case "beam": {
      const b = after as typeof before;
      return !samePoint(before.start, b.start) || !samePoint(before.end, b.end)
        || before.widthMm !== b.widthMm || before.depthMm !== b.depthMm
        || before.placement !== b.placement || before.partition?.level !== b.partition?.level;
    }
    case "column": {
      const b = after as typeof before;
      return !samePoint(before.position, b.position) || !samePoint(before.size, b.size)
        || before.placement !== b.placement || before.partition?.level !== b.partition?.level;
    }
    case "component": {
      const b = after as typeof before;
      return !samePoint(before.position, b.position) || !samePoint(before.size, b.size)
        || before.rotationDeg !== b.rotationDeg || before.placement !== b.placement
        || before.partition?.level !== b.partition?.level;
    }
    case "part": {
      const b = after as typeof before;
      return !samePoint(before.position, b.position) || before.offsetMm !== b.offsetMm
        || before.rotationDeg !== b.rotationDeg || before.levelId !== b.levelId
        || before.typeId !== b.typeId || before.mount !== b.mount;
    }
    case "run_segment": {
      const b = after as typeof before;
      return !samePoint3(before.start, b.start) || !samePoint3(before.end, b.end)
        || before.levelId !== b.levelId || before.size !== b.size;
    }
    case "grid": {
      const b = after as typeof before;
      return !samePoint(before.start, b.start) || !samePoint(before.end, b.end)
        || before.placement !== b.placement;
    }
    default:
      return before !== after;
  }
}

/** Joined walls may slide their far end while every opening stays put. The join check separately verifies each cut still fits. */
function changesOpeningHost(before: BimElement, after: BimElement | undefined): boolean {
  if (before.kind !== "wall" || !isLiveElement(after) || after.kind !== "wall") return true;
  if (stationAxisMoved(before, after) || before.thickness !== after.thickness || before.height !== after.height
    || before.partition?.level !== after.partition?.level || before.bodyProfile !== after.bodyProfile) return true;
  const a = before.placement;
  const b = after.placement;
  if (a === b) return false;
  // A moved endpoint must not mask a simultaneous elevation, slope or alignment change.
  return a?.kind !== "line" || b?.kind !== "line" || a.startOffsetMm !== a.endOffsetMm
    || canonicalJson({ ...a, end: b.end }) !== canonicalJson(b);
}

function systemChanged(before: BimElement, after: BimElement | undefined): boolean {
  if (before.kind !== "mep_system") return false;
  if (!after || after.kind !== "mep_system") return true;
  return before.systemKind !== after.systemKind
    || before.domain !== after.domain
    || canonicalJson(before.design ?? null) !== canonicalJson(after.design ?? null)
    || canonicalJson(before.fittingDefaults ?? null) !== canonicalJson(after.fittingDefaults ?? null)
    || canonicalJson(before.coefficientTable ?? null) !== canonicalJson(after.coefficientTable ?? null)
    || canonicalJson(before.values ?? null) !== canonicalJson(after.values ?? null);
}

function partTypeChanged(before: BimElement, after: BimElement | undefined): boolean {
  if (before.kind !== "part_type") return false;
  if (!after || after.kind !== "part_type") return true;
  return canonicalJson(before.definition) !== canonicalJson(after.definition);
}

function elementTypeChanged(before: BimElement, after: BimElement | undefined): boolean {
  if (before.kind !== "element_type") return false;
  if (!after || after.kind !== "element_type") return true;
  return canonicalJson(before.size ?? null) !== canonicalJson(after.size ?? null)
    || canonicalJson(before.values ?? null) !== canonicalJson(after.values ?? null);
}

function elementOnLevel(el: BimElement, level: Level): boolean {
  if ("levelId" in el && typeof el.levelId === "string" && el.levelId === level.id) return true;
  if ("placement" in el && el.placement && typeof el.placement === "object" && "levelId" in el.placement && el.placement.levelId === level.id) {
    return true;
  }
  if (!("levelId" in el) && el.partition?.level === level.name) return true;
  return false;
}

function hostRefIdsOfPart(el: Extract<BimElement, { kind: "part" }>): readonly ElementId[] {
  const out: ElementId[] = [];
  if (el.host && "elementId" in el.host && typeof el.host.elementId === "string" && el.host.elementId.length > 0) {
    out.push(asElementId(el.host.elementId));
  }
  if (el.supportedRunId) out.push(el.supportedRunId);
  if (el.castInId) out.push(el.castInId);
  return out;
}

/**
 * Discover existing elements not directly in `touchedIds` that are indirectly
 * mutated by writes to shared types, level elevations, systems or hosts.
 * Uses only indexed kind reads (never a full-model scan).
 */
export function discoverIndirectWrites(
  base: Pick<ModelState, "elements">,
  working: Readonly<Record<string, BimElement>>,
  touchedIds: readonly ElementId[],
): readonly IndirectWrite[] {
  if (touchedIds.length === 0) return [];
  const touched = new Set<string>(touchedIds);
  const changedPartTypes = new Set<string>();
  const changedElementTypes = new Set<string>();
  const changedLevels = new Map<string, Level>();
  const changedSystems = new Set<string>();
  const changedHosts = new Set<string>();
  const changedOpeningHosts = new Set<string>();

  for (const id of touchedIds) {
    const before = base.elements[id];
    const after = working[id];
    if (!before || before === after) continue;
    if (before.kind === "part_type") {
      if (partTypeChanged(before, after)) changedPartTypes.add(id);
      continue;
    }
    if (before.kind === "element_type") {
      if (elementTypeChanged(before, after)) changedElementTypes.add(id);
      continue;
    }
    if (before.kind === "level") {
      if (!after || after.kind !== "level" || after.elevationMm !== before.elevationMm) {
        changedLevels.set(id, before);
      }
      continue;
    }
    if (before.kind === "mep_system") {
      if (systemChanged(before, after)) changedSystems.add(id);
      continue;
    }
    if (HOST_CAPABLE_KINDS.has(before.kind) && hostGeometryChanged(before, after)) {
      changedHosts.add(id);
      if (changesOpeningHost(before, after)) changedOpeningHosts.add(id);
    }
  }

  if (
    changedPartTypes.size === 0
    && changedElementTypes.size === 0
    && changedLevels.size === 0
    && changedSystems.size === 0
    && changedHosts.size === 0
  ) {
    return [];
  }

  const out: IndirectWrite[] = [];
  const seen = new Set<string>();
  const add = (protectedElementId: ElementId, triggerElementId: ElementId, via: IndirectWriteVia, detail: string) => {
    const key = `${protectedElementId}|${triggerElementId}|${via}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ protectedElementId, triggerElementId, via, detail });
  };

  if (changedPartTypes.size > 0) {
    for (const part of elementsOfKind(base.elements, "part")) {
      if (!isLiveElement(part) || touched.has(part.id)) continue;
      if (changedPartTypes.has(part.typeId)) {
        add(part.id, asElementId(part.typeId), "part_type", `shares modified part type ${part.typeId}`);
      }
    }
  }

  if (changedElementTypes.size > 0) {
    for (const el of recordsOfKinds(base.elements, ELEMENT_CORE_KINDS)) {
      if (!isLiveElement(el) || touched.has(el.id)) continue;
      if (isCoreElement(el) && el.typeId && changedElementTypes.has(el.typeId)) {
        add(el.id, asElementId(el.typeId), "element_type", `shares modified element type ${el.typeId}`);
      }
    }
  }

  if (changedLevels.size > 0) {
    for (const el of recordsOfKinds(base.elements, LEVEL_HOSTED_KINDS)) {
      if (!isLiveElement(el) || touched.has(el.id)) continue;
      for (const [levelId, level] of changedLevels) {
        if (elementOnLevel(el, level)) {
          add(el.id, asElementId(levelId), "level", `is hosted on modified level ${level.name || levelId}`);
          break;
        }
      }
    }
  }

  if (changedSystems.size > 0) {
    for (const seg of elementsOfKind(base.elements, "run_segment")) {
      if (!isLiveElement(seg) || touched.has(seg.id)) continue;
      if (changedSystems.has(seg.systemId)) {
        add(seg.id, asElementId(seg.systemId), "system", `belongs to modified system ${seg.systemId}`);
      }
    }
    for (const fit of elementsOfKind(base.elements, "run_fitting")) {
      if (!isLiveElement(fit) || touched.has(fit.id)) continue;
      if (changedSystems.has(fit.systemId)) {
        add(fit.id, asElementId(fit.systemId), "system", `belongs to modified system ${fit.systemId}`);
      }
    }
  }

  if (changedHosts.size > 0) {
    for (const opening of elementsOfKind(base.elements, "opening")) {
      if (!isLiveElement(opening) || touched.has(opening.id)) continue;
      if (changedOpeningHosts.has(opening.hostId)) {
        add(opening.id, asElementId(opening.hostId), "host", `is hosted in modified element ${opening.hostId}`);
      }
    }
    for (const part of elementsOfKind(base.elements, "part")) {
      if (!isLiveElement(part) || touched.has(part.id)) continue;
      for (const hostId of hostRefIdsOfPart(part)) {
        if (changedHosts.has(hostId)) {
          add(part.id, hostId, "host", `is hosted on modified element ${hostId}`);
          break;
        }
      }
    }
    for (const comp of elementsOfKind(base.elements, "component")) {
      if (!isLiveElement(comp) || touched.has(comp.id)) continue;
      const anchor = anchorOfElement(comp);
      if (!anchor) continue;
      for (const sourceId of anchorSources(anchor)) {
        if (changedHosts.has(sourceId)) {
          add(comp.id, sourceId, "host", `is anchored to modified element ${sourceId}`);
          break;
        }
      }
    }
  }

  out.sort(
    (a, b) =>
      a.protectedElementId.localeCompare(b.protectedElementId)
      || a.triggerElementId.localeCompare(b.triggerElementId)
      || a.via.localeCompare(b.via),
  );
  return out;
}
