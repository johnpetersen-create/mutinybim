import { elementClass } from "../categories/element";
import { levelCandidates, ownLevelId } from "../fields/providers/level-room";
import { isIfcGuid } from "../ifc-ids";
import { hostVoidRow } from "../hosting/contract";
import { hostLineOf } from "../hosting/rows";
import { withModelStatePacks } from "../packs/scope";
import { flatSlabTopOffsetMm, slabIsSloped } from "../placement/slab-top";
import { wallBaseAtMm } from "../placement/surface-bind";
import { activeClassRegistry } from "../registry";
import type { FieldDef } from "../registry/types";
import { elementLevel } from "../surfaces/faces";
import type { BimElement, ModelState, Opening } from "../types";
import { rectangleAxis, straightPieceAxis, verticalPrism } from "./shape";
import type { IfcImportPlan, ImportFieldCheck, ImportFieldProbe, ImportFieldValue, ImportObjectCheckField, ImportObjectCheckProbe, ImportObjectEvidenceRow, ImportProduct, ImportStorey } from "./types";
import { isLiveElement } from "../store";
import { ambiguousImportSourceIds, evidenceText } from "./object-evidence";

/** Comparisons are opt-in and limited to fields with a corresponding source read and a known native field. */
export function wallFieldProbes(product: ImportProduct, fields: readonly FieldDef[]): ImportFieldProbe[] {
  const out: ImportFieldProbe[] = [];
  const [solid] = product.geometry.extrusions;
  const prism = solid && !solid.outerBound ? verticalPrism(product.geometry) : null;
  // A rectangular profile's short side; a footprint drawn as an outline (one with ends cut at an angle), the distance between its long sides.
  const thickness = prism ? (solid?.rectangle ? rectangleAxis(prism.outline) : straightPieceAxis(prism.outline, solid)?.axis)?.thickness : undefined;
  if (thickness !== undefined && Number.isFinite(thickness)) {
    const sourceField = solid?.rectangle ? "Short side of the IFC wall's rectangular profile in plan" : "Distance between the long sides of the IFC wall's footprint in plan";
    out.push({ kind: "wall-thickness", label: "Wall thickness", sourceField, sourceValue: lengthValue(thickness) });
  }
  for (const field of fields) {
    if (out.length >= 5) break;
    if (field.binding !== "instance" || field.valueType !== "boolean" || !field.key || !field.ifc || !("pset" in field.ifc)) continue;
    const { pset, property } = field.ifc;
    const group = product.properties[pset];
    if (!group || !Object.hasOwn(group, property)) continue;
    const value = group[property];
    out.push({
      kind: "flag",
      key: field.key,
      label: evidenceText(field.label, 120),
      sourceField: evidenceText(`${pset}.${property}`, 160),
      sourceValue: typeof value === "boolean" ? { kind: "boolean", value } : null,
    });
  }
  return out;
}

/** A narrow body-geometry and relationship comparison, not IFC placement or full body fidelity. */
export function openingFieldProbes(product: ImportProduct): ImportFieldProbe[] {
  const [solid] = product.geometry.extrusions;
  const prism = product.measuredOpeningPlacement && solid?.rectangle && !solid.outerBound ? verticalPrism(product.geometry) : null;
  const bounds = prism ? product.geometry.bounds : null;
  // The conversion prism accepts slightly tilted bodies. This independent reading does not.
  const upright = prism && solid && product.measuredOpeningBody && Math.hypot(solid.along.x, solid.along.y) <= 1e-6
    && solid.base.every((point) => Math.abs(point.z - (solid.base[0]?.z ?? NaN)) <= 1e-6) ? prism : null;
  const sourceWidth = product.overall.width;
  const box = solid?.rectangle;
  let axis: ImportFieldValue | null = null;
  if (upright && box && sourceWidth !== null && Number.isFinite(sourceWidth) && sourceWidth > 0) {
    const onX = Math.abs(box.x - sourceWidth) <= 1e-6;
    const onY = Math.abs(box.y - sourceWidth) <= 1e-6;
    // The width can be either edge, and a square profile doesn't identify one.
    const [a, b, c] = upright.outline;
    if (onX !== onY && a && b && c) axis = onX ? axisAngle(b.x - a.x, b.y - a.y) : axisAngle(c.x - b.x, c.y - b.y);
  }
  return [
    { kind: "opening-host", label: "Host wall", sourceField: "Wall GlobalId from one IFC fill and void relationship", sourceValue: globalIdValue(product.verifiedOpeningHostId) },
    ...(["x", "y"] as const).map((axis) => ({
      kind: "opening-centre" as const,
      axis,
      label: `Plan centre ${axis.toUpperCase()}`,
      sourceField: "Centre of the decoded IFC rectangular body bounds in proposal coordinates",
      sourceValue: bounds ? finiteLengthValue((bounds.min[axis] + bounds.max[axis]) / 2) : null,
    })),
    { kind: "opening-bottom", label: "Bottom elevation", sourceField: "Bottom of the upright IFC rectangular body in proposal coordinates", sourceValue: upright ? finiteLengthValue(upright.bottom) : null },
    { kind: "opening-width-axis", label: "Width axis in plan", sourceField: "Rectangle edge matching IFC OverallWidth, in degrees from +X, modulo 180", sourceValue: axis },
  ];
}

type ObjectCheckProbe = ImportFieldProbe & ImportObjectCheckProbe;
export type ImportObjectCheck = ImportFieldCheck & { readonly field: ImportObjectCheckField };

export const isObjectCheckProbe = (probe: ImportFieldProbe): probe is ObjectCheckProbe => probe.kind === "object-check";

/**
 * What a file says about one object, for the object checks (#2339): its IFC entity, the storey of one explicit
 * containment, the one system it is assigned to directly, and a plain slab's bottom and thickness (mm, proposal
 * coordinates). Absent or null: the file didn't say it unambiguously, and that check stays unread.
 */
export interface ImportObjectSourceReads {
  readonly entity?: string | null;
  readonly storeyId?: string | null;
  /** Unique name of the explicit building storey in the file, for checking levels explicitly tied by name (`linkedStoreys`). */
  readonly storeyName?: string | null;
  /** File-wide map from exact building-storey name to unique GlobalId (`null` when ambiguous or non-building-storey). */
  readonly storeyIdsByName?: Readonly<Record<string, string | null>>;
  readonly systemId?: string | null;
  readonly slabBottomMm?: number | null;
  readonly slabThicknessMm?: number | null;
}

/**
 * Map each exact storey name in `storeys` to its unique `IfcBuildingStorey`
 * GlobalId, or `null` when multiple storeys share that name, its GlobalId is
 * duplicated/invalid, or the container is a synthesized facility/site level.
 */
export function buildStoreyIdsByName(
  storeys: readonly ImportStorey[],
  sharedStoreys?: ReadonlySet<string>,
): Readonly<Record<string, string | null>> {
  const counts = new Map<string, number>();
  for (const s of storeys) {
    if (!s.name) continue;
    counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  }
  const map: Record<string, string | null> = {};
  for (const s of storeys) {
    if (!s.name) continue;
    const isRealStorey = !s.facilityKind && isIfcGuid(s.sourceId) && !sharedStoreys?.has(s.sourceId);
    if ((counts.get(s.name) ?? 0) > 1 || !isRealStorey) {
      map[s.name] = null;
    } else if (!Object.hasOwn(map, s.name)) {
      map[s.name] = s.sourceId;
    }
  }
  return map;
}

/** The source reads of one product, taken from the file independently of the rule's choices; never guessed from height or name. */
export function importObjectSourceReads(
  product: ImportProduct,
  storeyIdsByName?: Readonly<Record<string, string | null>>,
): ImportObjectSourceReads {
  const [solid] = product.geometry.extrusions;
  // One upright prism with a flat base and no cuts. A sloped, holed or cut body says nothing about one bottom or depth.
  const prism = product.measuredSlabBody && solid && !solid.circle && !solid.outerBound &&
    !solid.holes?.length && !solid.topCuts?.length && !solid.footCuts?.length && !product.openings && !product.features?.length &&
    Math.hypot(solid.along.x, solid.along.y) <= 1e-6 && solid.base.every((p) => Math.abs(p.z - (solid.base[0]?.z ?? NaN)) <= 1e-6)
    ? verticalPrism(product.geometry) : null;
  return {
    entity: product.writtenEntity ?? product.entity,
    storeyId: product.verifiedStoreyId ?? null,
    ...(storeyIdsByName ? { storeyIdsByName } : {}),
    systemId: product.verifiedSystemId ?? null,
    slabBottomMm: prism ? prism.bottom : null,
    slabThicknessMm: prism ? prism.top - prism.bottom : null,
  };
}

/**
 * Probes for the checks that apply to a landed record of `kind`: class and storey always, the system for a run or
 * fitting, bottom and thickness for a slab. `referenceId`: the linked model, for the storey a level carries;
 * `sourceVersion`: the version the run and its system must both have come from.
 */
export function objectCheckProbesOf(reads: ImportObjectSourceReads, kind: BimElement["kind"], referenceId: string, sourceVersion: string): ObjectCheckProbe[] {
  const probe = (
    field: ImportObjectCheckField,
    label: string,
    sourceField: string,
    sourceValue: ImportFieldValue | null,
    extra?: Pick<ImportObjectCheckProbe, "storeyIdsByName" | "sourceStoreyName">,
  ): ObjectCheckProbe =>
    ({ kind: "object-check", field, label, sourceField, sourceValue, referenceId, sourceVersion, ...extra });
  const length = (value: number | null | undefined) => (typeof value === "number" ? finiteLengthValue(value) : null);
  const storeyName = storeyNameValue(reads.storeyName ?? undefined);
  const storeySource = globalIdValue(reads.storeyId ?? undefined) ?? storeyName;
  const storeySourceField = storeySource?.kind === "storey-name"
    ? "Storey name from one explicit IFC containment relationship"
    : "Storey GlobalId from one explicit IFC containment relationship";
  const out = [
    probe("class", "IFC class", "Entity of the IFC object, compared to the landed class's registered IFC entity", ifcEntityValue(reads.entity ?? undefined)),
    probe("storey", "Building storey", storeySourceField, storeySource, {
      ...(reads.storeyIdsByName ? { storeyIdsByName: reads.storeyIdsByName } : {}),
      ...(storeyName ? { sourceStoreyName: storeyName.value } : {}),
    }),
  ];
  if (kind === "run_segment" || kind === "run_fitting") {
    out.push(probe("system", "Distribution system", "System GlobalId from one direct IFC group assignment", globalIdValue(reads.systemId ?? undefined)));
  }
  if (kind === "slab") {
    out.push(
      probe("slab_bottom", "Slab bottom elevation", "Bottom of one directly read upright IFC slab prism in proposal coordinates", length(reads.slabBottomMm)),
      probe("slab_thickness", "Slab thickness", "Depth of one directly read upright IFC slab prism", length(reads.slabThicknessMm)),
    );
  }
  return out;
}

export function objectCheckProbes(
  product: ImportProduct,
  kind: BimElement["kind"],
  referenceId: string,
  sourceVersion: string,
  storeyIdsByName?: Readonly<Record<string, string | null>>,
): ObjectCheckProbe[] {
  return objectCheckProbesOf(importObjectSourceReads(product, storeyIdsByName), kind, referenceId, sourceVersion);
}

/**
 * Compare stated source reads to one landed record: the receipt's comparison, for a reader that has the file's
 * values but not the proposal's receipt. The linked model and source version are the record's own provenance.
 */
export function checkImportedObject(reads: ImportObjectSourceReads, landed: BimElement, model: ModelState): ImportObjectCheck[] | undefined {
  const provenance = "provenance" in landed ? landed.provenance : undefined;
  return checkImportObjects(objectCheckProbesOf(reads, landed.kind, provenance?.ifcReferenceId ?? "", provenance?.source ?? ""), landed, model);
}

/** Compare object-check probes to the actual landed record and its model. A missing record produces no conclusion. */
export function checkImportObjects(probes: readonly ObjectCheckProbe[], landed: BimElement | undefined, model: ModelState): ImportObjectCheck[] | undefined {
  if (!landed || ("deleted" in landed && landed.deleted) || probes.length === 0) return undefined;
  return withModelStatePacks(model, () => probes.map((probe) => {
    const { field, label, sourceField, sourceValue } = probe;
    const resolved = landedObjectOutcome(probe, landed, model);
    return { field, label, sourceField, sourceValue, branchValue: resolved.branchValue, outcome: resolved.outcome };
  }));
}

/**
 * The object checks for every sampled converted row of `plan`, against `model` with the plan landed: the same
 * comparison a finished proposal's receipt makes, for a caller that lands the plan itself.
 */
export function importObjectCheckRows(plan: IfcImportPlan, model: ModelState, ambiguousIds?: ReadonlySet<string>): Extract<ImportObjectEvidenceRow, { outcome: "converted" }>[] {
  if (!plan.objectEvidence || !plan.fieldProbes) return [];
  const ambiguous = ambiguousIds ?? ambiguousImportSourceIds(model.elements, plan.report.source.id);
  return plan.objectEvidence.rows.flatMap((row) => {
    if (row.outcome !== "converted" || row.ambiguousSource || ambiguous.has(row.sourceId)) return [];
    const probes = plan.fieldProbes?.get(row.elementId)?.filter(isObjectCheckProbe) ?? [];
    // An aggregate can map a child to its parent's record. Never repeat the
    // parent's evidence as proof of the child, or compare a reused record id.
    const landed = model.elements[row.elementId];
    const source = landed && "provenance" in landed ? landed.provenance : undefined;
    if (!source || source.ifcGlobalId !== row.sourceId || source.source !== plan.report.source.id || source.ifcReferenceId !== probes[0]?.referenceId) return [];
    const objectChecks = checkImportObjects(probes, landed, model);
    return objectChecks ? [{ ...row, objectChecks }] : [];
  });
}

/** A receipt and a partial reader must follow the same placement. A missing
 * host in a slice is different from a record with no explicit level. */
export function importLevelSource(elements: ModelState["elements"], landed: BimElement) {
  const hostId = landed.kind === "opening" && !ownLevelId(landed) ? landed.hostId : undefined;
  const record = hostId === undefined ? landed : elements[hostId];
  if (!record) return { kind: "missing-host", hostId } as const;
  if (!isLiveElement(record)) return { kind: "deleted" } as const;
  const id = ownLevelId(record);
  return id ? { kind: "id", id } as const : { kind: "name", name: record.partition?.level ?? "" } as const;
}

/** Display picks the last matching level name. A receipt needs one live level,
 * and a missing explicit placement must never fall back to a different level. */
function checkedLevel(elements: ModelState["elements"], landed: BimElement) {
  const source = importLevelSource(elements, landed);
  if (source.kind === "id") {
    const level = elements[source.id];
    return level?.kind === "level" && isLiveElement(level) ? level : null;
  }
  if (source.kind !== "name") return null;
  const matches = levelCandidates(elements, source.name).filter(isLiveElement);
  return matches.length === 1 ? matches[0] : null;
}

function landedObjectOutcome(
  probe: ObjectCheckProbe,
  landed: BimElement,
  model: ModelState,
): { readonly branchValue: ImportFieldValue | null; readonly outcome: ImportFieldCheck["outcome"] } {
  if (probe.field === "storey") {
    return landedStoreyOutcome(probe, landed, model);
  }
  const branchValue = landedObjectValue(probe, landed, model);
  return { branchValue, outcome: outcomeOf(probe.sourceValue, branchValue) };
}

/**
 * Compare one explicit IFC building storey to the landed level's explicit tie
 * for `probe.referenceId`: either its synced `level.source` GlobalId or a
 * person's explicit storey-by-name tie (`level.linkedStoreys[referenceId]`).
 * Never guesses when multiple storeys share a name, when the source containment
 * was ambiguous/indirect, or when the level was matched only by name/height.
 */
function landedStoreyOutcome(
  probe: ObjectCheckProbe,
  landed: BimElement,
  model: ModelState,
): { readonly branchValue: ImportFieldValue | null; readonly outcome: ImportFieldCheck["outcome"] } {
  if (probe.sourceValue === null) return { branchValue: null, outcome: "unread" };
  const level = checkedLevel(model.elements, landed);
  if (!probe.referenceId || !level) return { branchValue: null, outcome: "not-carried" };

  // 1. Direct GlobalId tie from level creation or storey sync.
  if (level.source?.referenceId === probe.referenceId) {
    const branchValue = probe.sourceValue.kind === "storey-name"
      ? storeyNameValue(level.source.storeyName)
      : globalIdValue(level.source.storeyId);
    return { branchValue, outcome: outcomeOf(probe.sourceValue, branchValue) };
  }

  // 2. Explicit person-chosen storey tie by name (`set_level_linked_storey`).
  const chosenRaw = level.linkedStoreys && Object.hasOwn(level.linkedStoreys, probe.referenceId)
    ? level.linkedStoreys[probe.referenceId]
    : undefined;
  const chosen = storeyNameValue(chosenRaw);
  if (!chosen) return { branchValue: null, outcome: "not-carried" };

  if (probe.storeyIdsByName) {
    if (Object.hasOwn(probe.storeyIdsByName, chosen.value)) {
      const resolvedId = probe.storeyIdsByName[chosen.value];
      // Multiple storeys share this name (or container is not a building storey): ambiguous, never guess.
      if (resolvedId === null) return { branchValue: null, outcome: "unread" };
      const branchValue = probe.sourceValue.kind === "storey-name" ? chosen : globalIdValue(resolvedId);
      return { branchValue, outcome: outcomeOf(probe.sourceValue, branchValue) };
    }
    // Level is explicitly tied to a storey name absent from this file's building storeys: changed.
    return { branchValue: chosen, outcome: "changed" };
  }

  if (probe.sourceStoreyName) {
    if (chosen.value === probe.sourceStoreyName) {
      const branchValue = probe.sourceValue.kind === "global-id" ? probe.sourceValue : chosen;
      return { branchValue, outcome: "preserved" };
    }
    return { branchValue: chosen, outcome: "changed" };
  }

  // The level carries only a storey name while the caller supplied only a GlobalId without storey names.
  return { branchValue: null, outcome: "unread" };
}

function landedObjectValue(probe: ObjectCheckProbe, landed: BimElement, model: ModelState): ImportFieldValue | null {
  switch (probe.field) {
    case "class": {
      const classId = elementClass(model.elements, landed);
      return ifcEntityValue(classId ? activeClassRegistry().getClass(classId)?.ifc?.entity : undefined);
    }
    case "storey":
      return null;
    case "system": {
      if ((landed.kind !== "run_segment" && landed.kind !== "run_fitting") || !probe.sourceVersion) return null;
      const system = landed.systemId ? model.elements[landed.systemId] : undefined;
      return landed.provenance?.source === probe.sourceVersion && system?.kind === "mep_system" && isLiveElement(system) &&
        system.provenance?.source === probe.sourceVersion && system.provenance.ifcReferenceId === landed.provenance.ifcReferenceId
        ? globalIdValue(system.provenance.ifcGlobalId) : null;
    }
    case "slab_thickness":
      return landed.kind === "slab" ? finiteLengthValue(landed.thickness) : null;
    case "slab_bottom": {
      if (landed.kind !== "slab" || slabIsSloped(landed)) return null;
      const level = checkedLevel(model.elements, landed);
      return level ? finiteLengthValue(level.elevationMm + flatSlabTopOffsetMm(landed) - landed.thickness) : null;
    }
  }
}

function outcomeOf(source: ImportFieldValue | null, branch: ImportFieldValue | null): ImportFieldCheck["outcome"] {
  return source === null ? "unread"
    : branch === null ? "not-carried"
    : source.kind === branch.kind && source.value === branch.value ? "preserved" : "changed";
}

function ifcEntityValue(value: string | undefined): ImportFieldValue | null {
  return value && /^Ifc[A-Za-z0-9]{1,92}$/.test(value) ? { kind: "ifc-entity", value } : null;
}

/** Compare to the actual landed record. Missing or later-deleted records produce no conclusion. */
export function checkImportFields(probes: readonly ImportFieldProbe[], landed: BimElement | undefined, elements?: ModelState["elements"]): ImportFieldCheck[] | undefined {
  if (!landed || (landed.kind !== "wall" && landed.kind !== "opening")) return undefined;
  const verified = probes.flatMap((probe): ImportFieldCheck[] => {
    const { label, sourceField, sourceValue } = probe;
    let branchValue: ImportFieldValue | null;
    if (landed.kind === "wall") {
      if (probe.kind === "wall-thickness") branchValue = finiteLengthValue(landed.thickness);
      else if (probe.kind === "flag") {
        const values = landed.values;
        const read = values && Object.hasOwn(values, probe.key) ? values[probe.key] : undefined;
        branchValue = typeof read === "boolean" ? { kind: "boolean", value: read } : null;
      } else return [];
    } else if (probe.kind === "opening-centre") {
      branchValue = finiteLengthValue(landed.position[probe.axis]);
    } else if (probe.kind === "opening-bottom" || probe.kind === "opening-width-axis") {
      branchValue = elements ? nativeOpeningGeometry(landed, elements, probe.kind) : null;
    } else if (probe.kind === "opening-host") {
      const host = elements?.[landed.hostId];
      branchValue = host?.kind === "wall" && landed.provenance?.source && host.provenance?.source === landed.provenance.source
        ? globalIdValue(host.provenance.ifcGlobalId)
        : null;
    } else return [];
    return [{ label, sourceField, sourceValue, branchValue, outcome: outcomeOf(sourceValue, branchValue) }];
  });
  return verified.length > 0 ? verified : undefined;
}

function axisAngle(dx: number, dy: number): ImportFieldValue | null {
  if (!(Number.isFinite(dx) && Number.isFinite(dy)) || (dx === 0 && dy === 0)) return null;
  const angle = (((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 180;
  return { kind: "angle", unit: "deg", value: Number(angle.toFixed(6)) % 180 };
}

function nativeOpeningGeometry(opening: Opening, elements: ModelState["elements"], kind: "opening-bottom" | "opening-width-axis"): ImportFieldValue | null {
  const host = elements[opening.hostId];
  if (host?.kind !== "wall") return null;
  if (kind === "opening-width-axis") {
    const line = hostLineOf(host, elements);
    return line ? axisAngle(line.end.x - line.start.x, line.end.y - line.start.y) : null;
  }
  const level = elementLevel(elements, opening);
  // Read only this opening's void from the native row, not every opening on the wall.
  const profile = hostVoidRow(opening.kind)?.voidOf(opening, host, elements)?.profile;
  if (!level || !profile?.length) return null;
  const sill = Math.min(...profile.map((p) => p.y));
  return finiteLengthValue(level.elevationMm + wallBaseAtMm(host, opening.offset) + sill);
}

/** Ignore floating-point noise below one millionth of a millimetre. */
function lengthValue(value: number): ImportFieldValue {
  return { kind: "length", unit: "mm", value: Number(value.toFixed(6)) };
}

function finiteLengthValue(value: number): ImportFieldValue | null {
  return Number.isFinite(value) ? lengthValue(value) : null;
}

function globalIdValue(value: string | undefined): ImportFieldValue | null {
  return isIfcGuid(value) ? { kind: "global-id", value } : null;
}

function storeyNameValue(value: string | undefined): Extract<ImportFieldValue, { kind: "storey-name" }> | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 ? { kind: "storey-name", value: trimmed } : null;
}
