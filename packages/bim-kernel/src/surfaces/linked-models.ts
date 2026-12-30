// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "../types";
import type { LinkedSurfaceElement, LinkedSurfaceSource } from "./surfaces-at";
import { recordsOfKinds } from "../store";
import { storedFields } from "../stored-record";

export type LinkedOpeningKind = "door" | "window" | "opening";

// These are occurrence classes. Never infer geometry from a type object or an
// arbitrary class sharing a prefix (e.g. IfcWallType, IfcSpaceHeater).
const linkedKinds = new Map([
  ["IFCWALL", "wall"], ["IFCWALLSTANDARDCASE", "wall"], ["IFCWALLELEMENTEDCASE", "wall"], ["IFCCURTAINWALL", "wall"],
  ["IFCDOOR", "door"], ["IFCDOORSTANDARDCASE", "door"],
  ["IFCWINDOW", "window"], ["IFCWINDOWSTANDARDCASE", "window"],
  ["IFCOPENINGELEMENT", "opening"], ["IFCOPENINGSTANDARDCASE", "opening"],
  ["IFCSLAB", "slab"], ["IFCSLABSTANDARDCASE", "slab"], ["IFCSLABELEMENTEDCASE", "slab"],
  ["IFCCOLUMN", "column"], ["IFCCOLUMNSTANDARDCASE", "column"],
  ["IFCBEAM", "beam"], ["IFCBEAMSTANDARDCASE", "beam"],
  ["IFCROOF", "roof"], ["IFCSPACE", "space"], ["IFCCOVERING", "covering"],
  ["IFCSTAIR", "stair"], ["IFCFURNITURE", "furniture"],
]);

/** Shared occurrence kind for class-only linked indexes. A reader that knows more than the class asks `ifcOccurrenceKind`. */
export function linkedIfcKind(ifcClass: string): string {
  return linkedKinds.get(ifcClass.toUpperCase()) ?? "other";
}

// Occurrence classes again, IFC2X3 names and IFC4's own. A class not listed here is not a service.
const linkedServices = new Map<string, LinkedServiceKind>([
  ...["IFCPIPESEGMENT", "IFCDUCTSEGMENT", "IFCCABLESEGMENT", "IFCCABLECARRIERSEGMENT", "IFCFLOWSEGMENT"].map((c) => [c, "run"] as const),
  ...["IFCPIPEFITTING", "IFCDUCTFITTING", "IFCCABLEFITTING", "IFCCABLECARRIERFITTING", "IFCFLOWFITTING", "IFCJUNCTIONBOX"].map((c) => [c, "fitting"] as const),
  ...["IFCVALVE", "IFCDAMPER", "IFCAIRTERMINAL", "IFCAIRTERMINALBOX", "IFCSANITARYTERMINAL", "IFCWASTETERMINAL", "IFCFIRESUPPRESSIONTERMINAL", "IFCOUTLET", "IFCSWITCHINGDEVICE", "IFCLIGHTFIXTURE", "IFCFAN", "IFCPUMP",
    "IFCDUCTSILENCER", "IFCTANK", "IFCUNITARYEQUIPMENT", "IFCELECTRICDISTRIBUTIONBOARD", "IFCFLOWTERMINAL", "IFCFLOWCONTROLLER", "IFCFLOWMOVINGDEVICE", "IFCFLOWSTORAGEDEVICE", "IFCFLOWTREATMENTDEVICE", "IFCENERGYCONVERSIONDEVICE"].map((c) => [c, "device"] as const),
]);
export type LinkedServiceKind = "run" | "fitting" | "device";
/** A linked service’s role from its IFC occurrence class. Type objects have no physical role. */
export function linkedServiceKind(ifcClass: string): LinkedServiceKind | null {
  return linkedServices.get(ifcClass.toUpperCase()) ?? null;
}

/** What a file says an occurrence is. */
export interface IfcOccurrence {
  readonly ifcClass: string;
  /** Its PredefinedType, else its type's. */
  readonly predefinedType?: string | null;
  /** The class of the element it is a part of (IfcRelAggregates). */
  readonly partOf?: string | null;
}

/**
 * The kind of an IFC occurrence from everything the file says of it, not its
 * class alone: IFC writes a roof as an IfcRoof with no body, made of IfcSlab
 * parts, so a slab typed ROOF or a slab that is part of an IfcRoof is a roof.
 */
export function ifcOccurrenceKind({ ifcClass, predefinedType, partOf }: IfcOccurrence): string {
  const kind = linkedIfcKind(ifcClass);
  return kind === "slab" && (predefinedType?.toUpperCase() === "ROOF" || partOf?.toUpperCase() === "IFCROOF") ? "roof" : kind;
}

export function isLinkedWall(el: LinkedSurfaceElement, inferred = linkedIfcKind(el.ifcClass)): boolean {
  const kind = el.kind.toLowerCase();
  return kind === "wall" || kind === "curtain_wall" || inferred === "wall";
}

export function classifyLinkedOpening(el: LinkedSurfaceElement, inferred = linkedIfcKind(el.ifcClass)): LinkedOpeningKind | null {
  const kind = el.kind.toLowerCase();
  if (kind === "door" || inferred === "door") return "door";
  if (kind === "window" || inferred === "window") return "window";
  if (kind === "opening" || inferred === "opening") return "opening";
  return null;
}

export function isLinkedSpace(el: LinkedSurfaceElement, inferred = linkedIfcKind(el.ifcClass)): boolean {
  return el.kind.toLowerCase() === "space" || inferred === "space";
}

/** A linked reference visible to the caller, counted once even when also named by a level or view. */
export interface LinkedModelSummary {
  readonly id: string;
  /** The placement in this project when it differs from the shared source model id. */
  readonly linkedPlacementId?: string;
  readonly name: string;
  readonly format: "ifc" | "linked";
  readonly source: "host" | "model_reference";
  readonly revision?: string;
  readonly elementCount: number;
  readonly wallCount: number;
  readonly openingCount: number;
  readonly spaceCount: number;
  readonly levelCount: number;
}

/** Only inspect the caller's visible elements and the supplied linked sources. */
export function summarizeLinkedModels(
  sources: readonly LinkedSurfaceSource[],
  elements: Readonly<Record<string, BimElement>>,
): LinkedModelSummary[] {
  const levelsByRef = new Map<string, Set<string>>();
  const modelRefs = new Map<string, Omit<LinkedModelSummary, "id" | "source">>();
  function remember(id: string, storey?: string) {
    if (!modelRefs.has(id)) {
      modelRefs.set(id, { name: id, format: "ifc", elementCount: 0, wallCount: 0, openingCount: 0, spaceCount: 0, levelCount: 0 });
    }
    if (storey !== undefined) {
      let levels = levelsByRef.get(id);
      if (!levels) { levels = new Set(); levelsByRef.set(id, levels); }
      levels.add(storey);
    }
  }
  for (const el of recordsOfKinds(elements, ["level", "view", "reference_model", "linked_model"])) {
    if (el.kind === "level") {
      if (el.source?.referenceId) remember(el.source.referenceId, el.source.storeyId || el.id);
      if (el.linkedStoreys) {
        for (const [id, name] of Object.entries(el.linkedStoreys)) remember(id, name);
      }
    } else if (el.kind === "view" && el.props?.references) {
      for (const id of Object.keys(el.props.references)) remember(id);
    } else if ((el.kind as string) === "reference_model" || (el.kind as string) === "linked_model") {
      const rec = storedFields(el);
      const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : el.id;
      const fmt = typeof rec.format === "string" && rec.format.toLowerCase() === "ifc" ? "ifc" : "linked";
      const rev = typeof rec.revision === "string" ? rec.revision : typeof rec.revision === "number" ? String(rec.revision) : undefined;
      modelRefs.set(el.id, {
        name,
        format: fmt,
        ...(rev ? { revision: rev } : {}),
        elementCount: typeof rec.elementCount === "number" ? rec.elementCount : 0,
        wallCount: typeof rec.wallCount === "number" ? rec.wallCount : 0,
        openingCount: typeof rec.openingCount === "number" ? rec.openingCount : 0,
        spaceCount: typeof rec.spaceCount === "number" ? rec.spaceCount : 0,
        levelCount: typeof rec.levelCount === "number" ? rec.levelCount : 0,
      });
    }
  }
  const out: LinkedModelSummary[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    seen.add(s.modelId);
    if (s.linkId) seen.add(s.linkId);
    let wallCount = 0;
    let openingCount = 0;
    let spaceCount = 0;
    let storeyCount = 0;
    let hasIfcClass = false;
    for (const el of s.elements) {
      const cls = el.ifcClass.toUpperCase();
      if (cls.startsWith("IFC")) hasIfcClass = true;
      const kind = el.kind.toLowerCase();
      const inferred = linkedKinds.get(cls) ?? "other";
      if (isLinkedWall(el, inferred)) wallCount++;
      else if (classifyLinkedOpening(el, inferred)) openingCount++;
      else if (isLinkedSpace(el, inferred)) spaceCount++;
      else if (kind === "level" || kind === "storey" || cls === "IFCBUILDINGSTOREY") storeyCount++;
    }
    const levelCount = Math.max(storeyCount, levelsByRef.get(s.linkId || s.modelId)?.size ?? levelsByRef.get(s.modelId)?.size ?? 0);
    out.push({
      id: s.modelId,
      ...(s.linkId && s.linkId !== s.modelId ? { linkedPlacementId: s.linkId } : {}),
      name: s.label || s.modelId,
      format: hasIfcClass || s.elements.length === 0 ? "ifc" : "linked",
      source: "host",
      ...(s.revision ? { revision: s.revision } : {}),
      elementCount: s.elements.length,
      wallCount,
      openingCount,
      spaceCount,
      levelCount,
    });
  }
  for (const [id, info] of modelRefs) {
    if (seen.has(id)) continue;
    out.push({
      id,
      ...info,
      source: "model_reference",
      levelCount: Math.max(info.levelCount, levelsByRef.get(id)?.size ?? 0),
    });
  }
  return out;
}
