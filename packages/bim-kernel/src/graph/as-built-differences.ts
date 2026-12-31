// SPDX-License-Identifier: Apache-2.0
/**
 * As-built element differences with recorded reasons (#2261).
 *
 * Pure, trade-neutral kernel primitive comparing a baseline design snapshot
 * against an as-built snapshot. Classifies every changed physical element into
 * explicit categories (`moved`, `resized`, `retyped`, `added`, `removed`) and
 * joins all linked questions (`question`, `field_verify`, `assumption`),
 * recorded divergences, finding ledger decisions, and determinations.
 *
 * Honesty invariant: whenever a changed element has no linked recorded reason,
 * `hasRecordedReason` is `false` and `reasonSummary` is `"no recorded reason"`.
 * Private notes are stripped fail-closed before comparison or reporting.
 */
import { lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { RETRACTED_ACTION } from "../findings/disposition";
import { dispositionIndex } from "../findings/record";
import { findingIdSubjects, findingSourceKindOf } from "../findings/ref";
import { dispositionActionWords, dispositionInForce, MAIN_VIEW } from "../findings/standing";
import { allQuestions } from "../questions/question-index";
import type { Question } from "../questions/types";
import { isLiveElement, recordsOfKinds } from "../store";
import { storedFields } from "../stored-record";
import { divergencesIn } from "../submittals/records";
import type { BimElement, Level, ModelState, Vec2 } from "../types";
import { isDeterminationRecord, withoutPrivateNote } from "./records";
import type { DeterminationElement } from "./types";

export const NO_RECORDED_REASON = "no recorded reason" as const;

export type AsBuiltChangeCategory = "moved" | "resized" | "retyped" | "added" | "removed";

export interface AsBuiltMovement {
  readonly dxMm: number;
  readonly dyMm: number;
  readonly dzMm: number;
  readonly planarMm: number;
  readonly verticalMm: number;
  readonly distance3dMm: number;
}

export interface AsBuiltDimensionChange {
  readonly dimension: string;
  readonly beforeMm: number | null;
  readonly afterMm: number | null;
  readonly beforeText: string;
  readonly afterText: string;
}

export interface AsBuiltResize {
  readonly before: string;
  readonly after: string;
  readonly changes: readonly AsBuiltDimensionChange[];
}

export interface AsBuiltRetype {
  readonly beforeTypeId: string | null;
  readonly beforeTypeName: string | null;
  readonly afterTypeId: string | null;
  readonly afterTypeName: string | null;
}

export type AsBuiltReasonKind = "question" | "divergence" | "finding_decision" | "determination";

export interface AsBuiltReason {
  readonly kind: AsBuiltReasonKind;
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly summary: string;
  readonly recordType?: string;
}

export interface AsBuiltElementDifference {
  readonly elementId: string;
  readonly kind: string;
  readonly label: string;
  readonly levelId: string | null;
  readonly categories: readonly AsBuiltChangeCategory[];
  readonly movement: AsBuiltMovement | null;
  readonly resize: AsBuiltResize | null;
  readonly retype: AsBuiltRetype | null;
  readonly reasons: readonly AsBuiltReason[];
  readonly hasRecordedReason: boolean;
  /** Joined summaries of all linked recorded reasons, or `"no recorded reason"`. */
  readonly reasonSummary: string;
}

export interface AsBuiltDifferencesCounts {
  readonly total: number;
  readonly moved: number;
  readonly resized: number;
  readonly retyped: number;
  readonly added: number;
  readonly removed: number;
  readonly withReason: number;
  readonly withoutReason: number;
}

export interface AsBuiltDifferencesOptions {
  /** Optional subset of element IDs to inspect. Absent: all model elements in either snapshot. */
  readonly elementIds?: readonly string[];
  /** Optional subset of element kinds to inspect. */
  readonly kinds?: readonly string[];
  /** Optional subset of level IDs (or level names) to inspect. */
  readonly levelIds?: readonly string[];
  /** Minimum 3D displacement in mm to classify as `"moved"`. Default `0.5`. */
  readonly moveToleranceMm?: number;
  /** Minimum dimension change in mm to classify as `"resized"`. Default `0.5`. */
  readonly sizeToleranceMm?: number;
}

export interface AsBuiltDifferencesReport {
  readonly differences: readonly AsBuiltElementDifference[];
  readonly counts: AsBuiltDifferencesCounts;
  readonly checkedCount: number;
}

type ElementsMap = Readonly<Record<string, BimElement | null | undefined>>;

/** Document, setup, and bookkeeping record kinds excluded by default unless explicitly requested. */
const NON_PHYSICAL_KINDS = new Set<string>([
  "view",
  "view_template",
  "sheet",
  "sheet_set",
  "viewport",
  "drawing_item",
  "tag",
  "dimension",
  "organization",
  "question",
  "question_answer",
  "question_reply",
  "submittal",
  "divergence",
  "determination",
  "rule",
  "requirement_state",
  "observation",
  "finding_disposition",
  "gate",
  "stage_plan",
  "ifc_set",
  "mesh_file",
  "underlay_vectors",
  "review_assignment",
  "part_type",
  "element_type",
  "level",
  "construction_stage",
  "reference_plane",
  "service_catalog",
  "drawing_underlay",
  "mep_system",
]);

function roundMm(value: number): number {
  const r = Math.round(value * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function formatLength(value: number, units: UnitSystem): string {
  return lengthText(value, units);
}

function elementLabel(el: BimElement): string {
  const rec = storedFields(el);
  const mark = typeof rec.mark === "string" && rec.mark.trim() ? rec.mark.trim() : "";
  const number = typeof rec.number === "string" && rec.number.trim() ? rec.number.trim() : "";
  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "";
  const title = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "";
  const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : "";
  if (mark && name) return `${mark} — ${name}`;
  if (number && name) return `${number} — ${name}`;
  return mark || number || name || title || label || String(el.id);
}

function elementLevelId(el: BimElement): string | null {
  const rec = storedFields(el);
  if (typeof rec.levelId === "string" && rec.levelId.trim()) return rec.levelId;
  const part = rec.partition as { readonly level?: unknown } | undefined;
  if (typeof part?.level === "string" && part.level.trim()) return part.level;
  const placement = rec.placement as { readonly levelId?: unknown } | undefined;
  if (typeof placement?.levelId === "string" && placement.levelId.trim()) return placement.levelId;
  return null;
}

function buildLevelElevationIndex(elements: ElementsMap): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const raw of Object.values(elements)) {
    if (!isLiveElement(raw) || raw.kind !== "level") continue;
    const lvl = raw as Level;
    map.set(String(lvl.id), lvl.elevationMm);
    if (lvl.name) map.set(lvl.name, lvl.elevationMm);
  }
  return map;
}

function levelElevationOf(el: BimElement, levels: ReadonlyMap<string, number>): number {
  const lid = elementLevelId(el);
  return lid !== null ? (levels.get(lid) ?? 0) : 0;
}

interface Point3Mm {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function isVec2(v: unknown): v is Vec2 {
  return typeof v === "object" && v !== null && typeof (v as Vec2).x === "number" && typeof (v as Vec2).y === "number";
}

function readOptionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function readPointZ(pt: Vec2 & { readonly z?: unknown }): number | undefined {
  return typeof pt.z === "number" && Number.isFinite(pt.z) ? pt.z : undefined;
}

function anchorPointOf(el: BimElement, levels: ReadonlyMap<string, number>): Point3Mm | null {
  const rec = storedFields(el);
  const floor = levelElevationOf(el, levels);
  const placement = typeof rec.placement === "object" && rec.placement !== null ? (rec.placement as Record<string, unknown>) : undefined;
  const placementOffset = placement ? (readOptionalNumber(placement, "offsetMm") ?? readOptionalNumber(placement, "baseOffsetMm") ?? 0) : 0;
  const baseZ = floor + (readOptionalNumber(rec, "offsetMm") ?? readOptionalNumber(rec, "baseOffsetMm") ?? placementOffset);

  if (isVec2(rec.start) && isVec2(rec.end)) {
    const sz = readPointZ(rec.start);
    const ez = readPointZ(rec.end);
    const z = sz !== undefined && ez !== undefined ? floor + (sz + ez) / 2 : baseZ;
    return { x: (rec.start.x + rec.end.x) / 2, y: (rec.start.y + rec.end.y) / 2, z };
  }
  if (isVec2(rec.position)) {
    const pz = readPointZ(rec.position);
    return { x: rec.position.x, y: rec.position.y, z: pz !== undefined ? floor + pz : baseZ };
  }
  if (Array.isArray(rec.outline) && rec.outline.length > 0) {
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (const pt of rec.outline) {
      if (!isVec2(pt)) continue;
      sx += pt.x;
      sy += pt.y;
      n++;
    }
    if (n > 0) return { x: sx / n, y: sy / n, z: baseZ };
  }
  if (placement) {
    if (isVec2(placement.position)) return { x: placement.position.x, y: placement.position.y, z: baseZ };
    if (isVec2(placement.start) && isVec2(placement.end)) {
      return { x: (placement.start.x + placement.end.x) / 2, y: (placement.start.y + placement.end.y) / 2, z: baseZ };
    }
  }
  return null;
}

interface DimensionSnapshot {
  readonly numeric: ReadonlyMap<string, number>;
  readonly labels: ReadonlyMap<string, string>;
}

function polygonAreaMm2(pts: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a && b) sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function outlineExtent(pts: readonly Vec2[]): { readonly width: number; readonly depth: number; readonly areaM2: number } | null {
  if (pts.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of pts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { width: maxX - minX, depth: maxY - minY, areaM2: polygonAreaMm2(pts) / 1_000_000 };
}

function readDimensions(el: BimElement, units: UnitSystem): DimensionSnapshot {
  const rec = storedFields(el);
  const numeric = new Map<string, number>();
  const labels = new Map<string, string>();
  const addMm = (name: string, value: number | undefined) => {
    if (value === undefined || !Number.isFinite(value)) return;
    numeric.set(name, value);
    labels.set(name, formatLength(value, units));
  };

  // Line length (2D or 3D)
  if (isVec2(rec.start) && isVec2(rec.end)) {
    const dx = rec.end.x - rec.start.x;
    const dy = rec.end.y - rec.start.y;
    const sz = readPointZ(rec.start) ?? 0;
    const ez = readPointZ(rec.end) ?? 0;
    addMm("length", Math.hypot(dx, dy, ez - sz));
  }

  // Direct scalar dimensions on elements
  addMm("thickness", readOptionalNumber(rec, "thickness") ?? readOptionalNumber(rec, "thicknessMm"));
  addMm("width", readOptionalNumber(rec, "width") ?? readOptionalNumber(rec, "widthMm"));
  addMm("depth", readOptionalNumber(rec, "depth") ?? readOptionalNumber(rec, "depthMm"));
  addMm("height", readOptionalNumber(rec, "height") ?? readOptionalNumber(rec, "heightMm"));

  // Structured `size` / `profile` objects
  const sizeObj = (typeof rec.size === "object" && rec.size !== null ? rec.size : typeof rec.profile === "object" && rec.profile !== null ? rec.profile : undefined) as Record<string, unknown> | undefined;
  if (sizeObj) {
    if (typeof sizeObj.shape === "string") labels.set("shape", sizeObj.shape);
    addMm("width", readOptionalNumber(sizeObj, "width") ?? readOptionalNumber(sizeObj, "widthMm") ?? readOptionalNumber(sizeObj, "x"));
    addMm("height", readOptionalNumber(sizeObj, "height") ?? readOptionalNumber(sizeObj, "heightMm"));
    addMm("depth", readOptionalNumber(sizeObj, "depth") ?? readOptionalNumber(sizeObj, "depthMm") ?? readOptionalNumber(sizeObj, "y"));
    addMm("thickness", readOptionalNumber(sizeObj, "thicknessMm") ?? readOptionalNumber(sizeObj, "thickness"));
    addMm("diameter", readOptionalNumber(sizeObj, "diameter") ?? readOptionalNumber(sizeObj, "diameterMm"));
    addMm("nominal", readOptionalNumber(sizeObj, "nominalMm"));
    addMm("tradeSize", readOptionalNumber(sizeObj, "tradeSizeMm"));
  }

  // Outline footprint
  if (Array.isArray(rec.outline)) {
    const pts = rec.outline.filter(isVec2);
    const ext = outlineExtent(pts);
    if (ext) {
      addMm("spanX", ext.width);
      addMm("spanY", ext.depth);
      const areaMm2 = ext.areaM2 * 1_000_000;
      numeric.set("areaMm2", areaMm2);
      labels.set("areaMm2", `${(Math.round(ext.areaM2 * 100) / 100).toFixed(2)} m²`);
    }
  }

  return { numeric, labels };
}

function summarizeDimensions(snap: DimensionSnapshot): string {
  const parts: string[] = [];
  const shape = snap.labels.get("shape");
  if (shape) parts.push(shape);
  for (const [key, text] of snap.labels) {
    if (key === "shape") continue;
    const label = key === "areaMm2" ? "area" : key;
    parts.push(`${label} ${text}`);
  }
  return parts.join(", ") || "(unspecified)";
}

function detectResize(before: BimElement, after: BimElement, toleranceMm: number, units: UnitSystem): AsBuiltResize | null {
  const b = readDimensions(before, units);
  const a = readDimensions(after, units);
  const keys = [...new Set([...b.labels.keys(), ...a.labels.keys()])].sort();
  const changes: AsBuiltDimensionChange[] = [];

  for (const key of keys) {
    const bn = b.numeric.get(key);
    const an = a.numeric.get(key);
    const bt = b.labels.get(key) ?? "(none)";
    const at = a.labels.get(key) ?? "(none)";
    if (key === "areaMm2") {
      // Compare area with scaled mm^2 tolerance (~0.001 m^2)
      if (bn !== undefined && an !== undefined && Math.abs(an - bn) <= Math.max(toleranceMm * 100, 1000)) continue;
      if (bn === undefined && an === undefined && bt === at) continue;
      changes.push({ dimension: "area", beforeMm: bn !== undefined ? roundMm(bn) : null, afterMm: an !== undefined ? roundMm(an) : null, beforeText: bt, afterText: at });
      continue;
    }
    if (bn !== undefined && an !== undefined) {
      if (Math.abs(an - bn) <= toleranceMm) continue;
      changes.push({ dimension: key, beforeMm: roundMm(bn), afterMm: roundMm(an), beforeText: bt, afterText: at });
    } else if (bt !== at) {
      changes.push({ dimension: key, beforeMm: bn !== undefined ? roundMm(bn) : null, afterMm: an !== undefined ? roundMm(an) : null, beforeText: bt, afterText: at });
    }
  }

  if (changes.length === 0) return null;
  return { before: summarizeDimensions(b), after: summarizeDimensions(a), changes };
}

function typeIdentifierOf(el: BimElement): { readonly id: string | null; readonly inlineName: string | null } {
  const rec = storedFields(el);
  if (typeof rec.typeId === "string" && rec.typeId.trim()) return { id: rec.typeId.trim(), inlineName: null };
  if (typeof rec.wallType === "string" && rec.wallType.trim()) return { id: rec.wallType.trim(), inlineName: rec.wallType.trim() };
  if (typeof rec.typeName === "string" && rec.typeName.trim()) return { id: rec.typeName.trim(), inlineName: rec.typeName.trim() };
  if (typeof rec.sectionName === "string" && rec.sectionName.trim()) return { id: rec.sectionName.trim(), inlineName: rec.sectionName.trim() };
  return { id: null, inlineName: null };
}

function resolveTypeName(typeId: string | null, inlineName: string | null, elements: ElementsMap): string | null {
  if (!typeId) return null;
  const rec = elements[typeId];
  if (isLiveElement(rec)) {
    if (rec.kind === "part_type") return rec.definition.typeName || typeId;
    if (rec.kind === "element_type") return rec.name || typeId;
  }
  return inlineName ?? typeId;
}

function detectRetype(before: BimElement, after: BimElement, baselineElements: ElementsMap, asBuiltElements: ElementsMap): AsBuiltRetype | null {
  const b = typeIdentifierOf(before);
  const a = typeIdentifierOf(after);
  if (b.id === a.id) return null;
  return {
    beforeTypeId: b.id,
    beforeTypeName: resolveTypeName(b.id, b.inlineName, baselineElements) ?? resolveTypeName(b.id, b.inlineName, asBuiltElements),
    afterTypeId: a.id,
    afterTypeName: resolveTypeName(a.id, a.inlineName, asBuiltElements) ?? resolveTypeName(a.id, a.inlineName, baselineElements),
  };
}

function questionTargetIds(q: Question): readonly string[] {
  return q.anchor && "elementIds" in q.anchor && Array.isArray(q.anchor.elementIds) ? q.anchor.elementIds.map(String) : [];
}

function determinationTargetIds(d: DeterminationElement): readonly string[] {
  const subj = d.determination.subject as { readonly id?: unknown; readonly ids?: unknown };
  const out: string[] = [];
  if (typeof subj.id === "string" && subj.id) out.push(subj.id);
  if (Array.isArray(subj.ids)) for (const id of subj.ids) if (typeof id === "string" && id) out.push(id);
  return out;
}

function collectReasonsIndex(
  baselineElements: ElementsMap,
  asBuiltElements: ElementsMap,
  changedIds: ReadonlySet<string>,
): ReadonlyMap<string, readonly AsBuiltReason[]> {
  const byElement = new Map<string, Map<string, AsBuiltReason>>();
  const add = (elementId: string, reason: AsBuiltReason) => {
    if (!changedIds.has(elementId)) return;
    let bucket = byElement.get(elementId);
    if (!bucket) {
      bucket = new Map();
      byElement.set(elementId, bucket);
    }
    const key = `${reason.kind}:${reason.id}`;
    // As-built snapshot is scanned first so the latest record status/answer wins over baseline.
    if (!bucket.has(key)) bucket.set(key, reason);
  };

  const scan = (rawMap: ElementsMap) => {
    const liveMap: Record<string, BimElement> = {};
    for (const [id, raw] of Object.entries(rawMap)) {
      if (isLiveElement(raw)) liveMap[id] = withoutPrivateNote(raw, null);
    }

    // 1. Questions (question, field_verify, assumption, and open workflow types)
    for (const q of allQuestions(liveMap)) {
      if (q.status === "withdrawn") continue;
      const summary = q.answer ? `${q.text} — ${q.answer}` : q.text;
      const reason: AsBuiltReason = {
        kind: "question",
        id: String(q.id),
        label: q.number || String(q.id),
        status: q.status,
        summary,
        recordType: q.type,
      };
      for (const eid of questionTargetIds(q)) add(eid, reason);
    }

    // 2. Recorded divergences
    for (const d of divergencesIn(liveMap)) {
      const reason: AsBuiltReason = {
        kind: "divergence",
        id: String(d.id),
        label: d.divergence.approvedProduct.label,
        status: "divergence",
        summary: d.divergence.notes || d.divergence.approvedProduct.label,
        recordType: "divergence",
      };
      for (const eid of d.divergence.designBasis?.elementIds ?? []) add(String(eid), reason);
    }

    // 3. Finding ledger decisions (active non-retracted dispositions)
    const dispIdx = dispositionIndex(liveMap);
    for (const findingId of dispIdx.byFinding.keys()) {
      const inForce = dispositionInForce(findingId, dispIdx, MAIN_VIEW);
      if (!inForce) continue;
      const d = inForce.held.disposition;
      if (d.action === RETRACTED_ACTION) continue;
      const subjects = new Set<string>(findingIdSubjects(findingId, { elements: liveMap }, changedIds));
      for (const eid of d.elementIds ?? []) subjects.add(String(eid));
      const reason: AsBuiltReason = {
        kind: "finding_decision",
        id: inForce.held.recordId ? String(inForce.held.recordId) : findingId,
        label: `${dispositionActionWords(d.action)} (${findingId})`,
        status: d.action,
        summary: d.reason,
        recordType: findingSourceKindOf(findingId),
      };
      for (const eid of subjects) add(eid, reason);
    }

    // 4. Determinations (non-superseded)
    for (const el of recordsOfKinds(liveMap, ["determination"])) {
      if (!isLiveElement(el) || !isDeterminationRecord(el)) continue;
      const det = el.determination;
      if (det.status === "superseded") continue;
      const reason: AsBuiltReason = {
        kind: "determination",
        id: String(el.id),
        label: det.title ?? det.key,
        status: det.status,
        summary: det.publicNote ?? det.reasoning ?? det.key,
        recordType: "determination",
      };
      for (const eid of determinationTargetIds(el)) add(eid, reason);
    }
  };

  scan(asBuiltElements);
  scan(baselineElements);

  const out = new Map<string, readonly AsBuiltReason[]>();
  const kindOrder: Record<AsBuiltReasonKind, number> = { question: 0, divergence: 1, finding_decision: 2, determination: 3 };
  for (const [eid, map] of byElement) {
    out.set(
      eid,
      [...map.values()].sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    );
  }
  return out;
}

/**
 * Collects all linked recorded reasons (questions / field-verify records,
 * divergences, active finding ledger decisions, and non-superseded
 * determinations) referencing any ID in `elementIds`, stripping private notes
 * fail-closed (#2261).
 */
export function recordedReasonsForElements(
  model: (Pick<ModelState, "elements"> & { readonly settings?: ModelState["settings"] }) | ElementsMap,
  elementIds: ReadonlySet<string> | readonly string[],
): ReadonlyMap<string, readonly AsBuiltReason[]> {
  const hasModel = "elements" in model && typeof model.elements === "object" && model.elements !== null && !("kind" in model);
  const elements: ElementsMap = hasModel ? (model as Pick<ModelState, "elements">).elements : (model as ElementsMap);
  const idSet = elementIds instanceof Set ? elementIds : new Set(elementIds);
  if (idSet.size === 0) return new Map();
  return collectReasonsIndex({}, elements, idSet);
}

/**
 * Compare a baseline design snapshot against an as-built snapshot, classifying
 * each changed element (`moved`, `resized`, `retyped`, `added`, `removed`) and
 * joining all linked recorded reasons (questions, field-verify records,
 * divergences, finding ledger decisions, and determinations).
 *
 * Elements with no linked recorded reason explicitly report
 * `hasRecordedReason: false` and `reasonSummary: "no recorded reason"`.
 */
export function asBuiltDifferences(
  baseline: (Pick<ModelState, "elements"> & { readonly settings?: ModelState["settings"] }) | ElementsMap,
  asBuilt: (Pick<ModelState, "elements"> & { readonly settings?: ModelState["settings"] }) | ElementsMap,
  options: AsBuiltDifferencesOptions = {},
): AsBuiltDifferencesReport {
  const baselineHasModel = "elements" in baseline && typeof baseline.elements === "object" && baseline.elements !== null && !("kind" in baseline);
  const asBuiltHasModel = "elements" in asBuilt && typeof asBuilt.elements === "object" && asBuilt.elements !== null && !("kind" in asBuilt);
  const baselineElements: ElementsMap = baselineHasModel ? (baseline as Pick<ModelState, "elements">).elements : (baseline as ElementsMap);
  const asBuiltElements: ElementsMap = asBuiltHasModel ? (asBuilt as Pick<ModelState, "elements">).elements : (asBuilt as ElementsMap);
  const displayUnits: UnitSystem = asBuiltHasModel && (asBuilt as { readonly settings?: ModelState["settings"] }).settings
    ? unitSystemOf(asBuilt as { readonly settings?: ModelState["settings"] })
    : baselineHasModel && (baseline as { readonly settings?: ModelState["settings"] }).settings
      ? unitSystemOf(baseline as { readonly settings?: ModelState["settings"] })
      : "metric";

  const moveTol = options.moveToleranceMm ?? 0.5;
  const sizeTol = options.sizeToleranceMm ?? 0.5;
  const explicitIds = options.elementIds ? new Set(options.elementIds.filter((s) => s.length > 0)) : null;
  const kindFilter = options.kinds ? new Set(options.kinds.filter((s) => s.length > 0)) : null;
  const levelFilter = options.levelIds ? new Set(options.levelIds.filter((s) => s.length > 0)) : null;

  const baseLevels = buildLevelElevationIndex(baselineElements);
  const builtLevels = buildLevelElevationIndex(asBuiltElements);

  const candidateIds = explicitIds
    ? [...explicitIds].sort()
    : [...new Set([...Object.keys(baselineElements), ...Object.keys(asBuiltElements)])].sort();

  interface DraftDiff {
    readonly elementId: string;
    readonly kind: string;
    readonly label: string;
    readonly levelId: string | null;
    readonly categories: readonly AsBuiltChangeCategory[];
    readonly movement: AsBuiltMovement | null;
    readonly resize: AsBuiltResize | null;
    readonly retype: AsBuiltRetype | null;
  }

  const drafts: DraftDiff[] = [];
  let checkedCount = 0;

  for (const id of candidateIds) {
    const rawBefore = baselineElements[id];
    const rawAfter = asBuiltElements[id];
    const liveBefore = isLiveElement(rawBefore) ? withoutPrivateNote(rawBefore, null) : null;
    const liveAfter = isLiveElement(rawAfter) ? withoutPrivateNote(rawAfter, null) : null;
    const activeEl = liveAfter ?? liveBefore;
    if (!activeEl) continue;

    const kind = activeEl.kind;
    if (kindFilter) {
      if (!kindFilter.has(kind)) continue;
    } else if (!explicitIds && NON_PHYSICAL_KINDS.has(kind)) {
      continue;
    }

    const beforeLevel = liveBefore ? elementLevelId(liveBefore) : null;
    const afterLevel = liveAfter ? elementLevelId(liveAfter) : null;
    if (levelFilter) {
      const inLevel = (beforeLevel !== null && levelFilter.has(beforeLevel)) || (afterLevel !== null && levelFilter.has(afterLevel));
      if (!inLevel) continue;
    }

    checkedCount++;

    if (!liveBefore && liveAfter) {
      drafts.push({
        elementId: id,
        kind: liveAfter.kind,
        label: elementLabel(liveAfter),
        levelId: afterLevel,
        categories: ["added"],
        movement: null,
        resize: null,
        retype: null,
      });
      continue;
    }

    if (liveBefore && !liveAfter) {
      drafts.push({
        elementId: id,
        kind: liveBefore.kind,
        label: elementLabel(liveBefore),
        levelId: beforeLevel,
        categories: ["removed"],
        movement: null,
        resize: null,
        retype: null,
      });
      continue;
    }

    if (!liveBefore || !liveAfter) continue;
    const before = liveBefore;
    const after = liveAfter;
    const categories: AsBuiltChangeCategory[] = [];

    // 1. Moved?
    let movement: AsBuiltMovement | null = null;
    const pBefore = anchorPointOf(before, baseLevels);
    const pAfter = anchorPointOf(after, builtLevels);
    if (pBefore && pAfter) {
      const dx = pAfter.x - pBefore.x;
      const dy = pAfter.y - pBefore.y;
      const dz = pAfter.z - pBefore.z;
      const planar = Math.hypot(dx, dy);
      const vertical = Math.abs(dz);
      const dist3d = Math.hypot(dx, dy, dz);
      if (dist3d > moveTol) {
        movement = {
          dxMm: roundMm(dx),
          dyMm: roundMm(dy),
          dzMm: roundMm(dz),
          planarMm: roundMm(planar),
          verticalMm: roundMm(vertical),
          distance3dMm: roundMm(dist3d),
        };
        categories.push("moved");
      }
    }

    // 2. Resized?
    const resize = detectResize(before, after, sizeTol, displayUnits);
    if (resize) categories.push("resized");

    // 3. Retyped?
    const retype = detectRetype(before, after, baselineElements, asBuiltElements);
    if (retype) categories.push("retyped");

    if (categories.length === 0) continue;

    drafts.push({
      elementId: id,
      kind: after.kind,
      label: elementLabel(after),
      levelId: afterLevel ?? beforeLevel,
      categories,
      movement,
      resize,
      retype,
    });
  }

  const changedSet = new Set(drafts.map((d) => d.elementId));
  const reasonsByElement = collectReasonsIndex(baselineElements, asBuiltElements, changedSet);

  let moved = 0;
  let resized = 0;
  let retyped = 0;
  let added = 0;
  let removed = 0;
  let withReason = 0;
  let withoutReason = 0;

  const differences: AsBuiltElementDifference[] = drafts.map((d) => {
    for (const c of d.categories) {
      if (c === "moved") moved++;
      else if (c === "resized") resized++;
      else if (c === "retyped") retyped++;
      else if (c === "added") added++;
      else if (c === "removed") removed++;
    }
    const reasons = reasonsByElement.get(d.elementId) ?? [];
    const hasRecordedReason = reasons.length > 0;
    if (hasRecordedReason) withReason++;
    else withoutReason++;
    const reasonSummary = hasRecordedReason
      ? reasons.map((r) => `${r.label} (${r.status}): ${r.summary}`).join("; ")
      : NO_RECORDED_REASON;
    return {
      ...d,
      reasons,
      hasRecordedReason,
      reasonSummary,
    };
  });

  return {
    differences,
    counts: {
      total: differences.length,
      moved,
      resized,
      retyped,
      added,
      removed,
      withReason,
      withoutReason,
    },
    checkedCount,
  };
}
