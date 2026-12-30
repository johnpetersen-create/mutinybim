import { lengthText, type UnitSystem } from "../display-units";
import { round, roundVec } from "../geometry";
import { recordsOfKinds } from "../store";
import { lineLevelId } from "../joins/rows";
import { CLASSIFIED_KINDS, ELEMENT_CORE_KINDS, isClassifiedElement, isCoreElement, type ClassifiedElement, type CoreElement } from "../elements/feature";
import { linkedPlanFrame } from "../surfaces/linked-geometry";
import type { LinkedSurfaceElement, LinkedSurfaceSource } from "../surfaces/surfaces-at";
import type { BimElement, ElementId, LinkedCopySnapshot, LinkedCopyStamp, Vec2 } from "../types";
import { linkedElementKey, type LinkedReferenceIndex, type LineLikeShape, type ReferenceItem } from "./index-geometry";

/**
 * Copies of a linked model's elements, kept in step with the link. A copy is
 * an ordinary element of ours (a wall, an opening …) whose provenance says
 * where it came from: the linked model (by its stable link id), the source's
 * IFC GlobalId, the version copied and a fingerprint of the source's shape
 * then (`LinkedCopyStamp`, written by `set_element_linked_copy`).
 *
 * When the link updates, `linkedCopyReview` lists the copies whose source
 * moved, changed or disappeared. Each row is settled by the person: take the
 * link's new shape, or keep theirs (which records the new version as seen).
 * Trade-agnostic: which kinds are made from which linked elements is the
 * caller's (an add-on's) choice.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Native line copies snap both ends to whole millimetres independently
 * from the width. Use the same geometry for hosted stations and comparison. */
export function linkedCopyLine(line: Pick<LineLikeShape, "axis" | "widthMm">) {
  const point = (p: Vec2): Vec2 => ({ x: Math.round(p.x), y: Math.round(p.y) });
  return {
    axis: { start: point(line.axis.start), end: point(line.axis.end) },
    widthMm: Math.max(1, Math.round(line.widthMm)),
  };
}

/** Shapes closer than this are the same (model mm): exporters wobble a few tenths. */
const SAME_MM = 2;

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const snap = (n: number): number => Math.round(n / SAME_MM) * SAME_MM;

/** A linked element's shape as a short stable code: its plan outline and height range, to the nearest 2 mm, and its IFC class. */
export function linkedFingerprint(item: ReferenceItem): string {
  const outline = [...item.outline].map((p) => `${snap(p.x)},${snap(p.y)}`).sort().join(";");
  return fnv(`${item.ifcClass}|${outline}|${snap(item.minZ)},${snap(item.maxZ)}`);
}

/** The version a linked model's index was read from (its id when the host sent none). */
export function linkedVersionOf(index: LinkedReferenceIndex, linkId: string): string | null {
  const s = index.sources.find((x) => x.id === linkId);
  return s ? (s.version ?? s.id) : null;
}

/** The stamp a copy of this linked element gets now. */
export function linkedCopyStampOf(index: LinkedReferenceIndex, item: ReferenceItem): LinkedCopyStamp {
  return { linkId: item.ref.sourceId, globalId: item.ref.globalId, version: linkedVersionOf(index, item.ref.sourceId) ?? item.ref.sourceId, fingerprint: linkedFingerprint(item) };
}

export type LinkedCopyElement = CoreElement | ClassifiedElement;

const LINKED_COPY_KINDS: readonly string[] = [...ELEMENT_CORE_KINDS, ...CLASSIFIED_KINDS];

/** The stamp on an element, when it is a copy of a linked element. */
export function linkedCopyStamp(el: BimElement | undefined): LinkedCopyStamp | null {
  if (!el || (!isCoreElement(el) && !isClassifiedElement(el))) return null;
  return el.provenance?.linkedCopy ?? null;
}

/** Every copy of a linked element in the model (read by kind, never a model scan). */
export function linkedCopiesOf(elements: Elements): Array<{ readonly el: LinkedCopyElement; readonly stamp: LinkedCopyStamp }> {
  const out: Array<{ el: LinkedCopyElement; stamp: LinkedCopyStamp }> = [];
  for (const el of recordsOfKinds(elements, LINKED_COPY_KINDS)) {
    if ("deleted" in el && el.deleted) continue;
    const stamp = linkedCopyStamp(el);
    if (stamp && (isCoreElement(el) || isClassifiedElement(el))) out.push({ el, stamp });
  }
  return out;
}

/** The copy of a linked element already in the model, if any. */
export function existingLinkedCopy(elements: Elements, linkId: string, globalId: string): LinkedCopyElement | null {
  return linkedCopiesOf(elements).find((c) => c.stamp.linkId === linkId && c.stamp.globalId === globalId)?.el ?? null;
}

export type LinkedCopyStatus = "changed" | "gone";

export interface LinkedCopyRow {
  readonly elementId: ElementId;
  readonly kind: string;
  readonly stamp: LinkedCopyStamp;
  readonly status: LinkedCopyStatus;
  /** What happened, in words, with distances in the requested display units. */
  readonly words: string;
  /** The source as the link has it now (null when it is gone). */
  readonly source: ReferenceItem | null;
  /** Its linked model's label. */
  readonly sourceLabel: string;
}

export interface LinkedCopyReview {
  readonly rows: readonly LinkedCopyRow[];
  /** Copies whose source is unchanged. */
  readonly current: number;
  /** Copies of linked models not loaded here (nothing can be said about them yet). */
  readonly notLoaded: number;
}

function lineEnds(el: LinkedCopyElement): readonly [Vec2, Vec2] | null {
  return "start" in el && "end" in el && typeof el.start === "object" && typeof el.end === "object" ? [el.start as Vec2, el.end as Vec2] : null;
}

/** How far a line copy is from its source's centre line now (the larger of its two ends), mm; null when either isn't a line. */
function shiftMm(el: LinkedCopyElement, item: ReferenceItem): number | null {
  const ends = lineEnds(el);
  if (!ends || !item.line) return null;
  const { start, end } = item.line.axis;
  const d = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
  const [a, b] = ends;
  return Math.min(Math.max(d(a, start), d(b, end)), Math.max(d(a, end), d(b, start)));
}

/** The copies whose linked source moved, changed or left its model, west to east. The element-only read defaults to its original metric units. */
export function linkedCopyReview(elements: Elements, index: LinkedReferenceIndex, units: UnitSystem = "metric"): LinkedCopyReview {
  const rows: LinkedCopyRow[] = [];
  let current = 0;
  let notLoaded = 0;
  for (const { el, stamp } of linkedCopiesOf(elements)) {
    const source = index.sources.find((s) => s.id === stamp.linkId);
    if (!source) {
      notLoaded += 1;
      continue;
    }
    const item = index.byKey.get(linkedElementKey({ sourceId: stamp.linkId, globalId: stamp.globalId })) ?? null;
    if (!item) {
      rows.push({ elementId: el.id, kind: el.kind, stamp, status: "gone", words: `The linked element this ${el.kind} was copied from is no longer in ${source.label}.`, source: null, sourceLabel: source.label });
      continue;
    }
    if (linkedFingerprint(item) === stamp.fingerprint) {
      current += 1;
      continue;
    }
    const shift = shiftMm(el, item);
    const what = shift !== null && shift > SAME_MM ? `moved ${lengthText(shift, units)}` : "changed";
    rows.push({ elementId: el.id, kind: el.kind, stamp, status: "changed", words: `The linked ${item.rule.noun} this ${el.kind} was copied from ${what} in ${source.label}.`, source: item, sourceLabel: source.label });
  }
  return { rows, current, notLoaded };
}

/** Elements of `kinds` hosted on `hostId` (an opening's `hostId`). */
export function hostedOn(elements: Elements, hostId: string, kinds: readonly string[] = ["opening"]): BimElement[] {
  return recordsOfKinds(elements, kinds).filter((el) => "hostId" in el && el.hostId === hostId && !("deleted" in el && el.deleted));
}

/** Where a linked opening sits along a host line, mm from its start, kept clear of the ends by half its width; null when it doesn't fit. */
export function stationAlong(start: Vec2, end: Vec2, at: Vec2, widthMm: number): number | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < widthMm) return null;
  const along = ((at.x - start.x) * dx + (at.y - start.y) * dy) / len;
  return Math.round(Math.min(len - widthMm / 2, Math.max(widthMm / 2, along)));
}

/** The level a line copy (a wall) stands on, so its update is made on the same level; null when it has none. */
export function linkedCopyLevelId(elements: Elements, el: BimElement): ElementId | null {
  if (el.kind !== "wall") return null;
  const id = lineLevelId(el, elements);
  return id === "" ? null : id;
}

// ---------------------------------------------------------------------------
// Generic linked-element pose, provenance stamping, and revision delta engine
// over `LinkedSurfaceSource[]` (works for parts and every core/classified kind).

/** Default angular threshold (degrees) above which a linked element counts as rotated. */
export const LINKED_COPY_ROTATE_TOLERANCE_DEG = 1;
/** Default linear threshold (mm) above which a linked element counts as moved. */
export const LINKED_COPY_MOVE_TOLERANCE_MM = SAME_MM;

/** Plan placement and dimensions extracted from a linked surface element's hull or box. */
export interface LinkedElementPose {
  readonly center: Vec2;
  readonly baseMm: number;
  readonly topMm: number;
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly rotationDeg: number;
}

function normalizeAngleDeg(deg: number): number {
  let a = ((deg % 360) + 540) % 360 - 180;
  if (a <= -180) a += 360;
  return Object.is(a, -0) ? 0 : round(a, 1);
}

/** Shortest unsigned angular separation between two plan angles in degrees, [0, 180]. */
export function linkedAngleDeltaDeg(aDeg: number, bDeg: number): number {
  const diff = Math.abs((((bDeg - aDeg) % 360) + 540) % 360 - 180);
  return round(diff, 1);
}

function hullCentroidOf(el: LinkedSurfaceElement): Vec2 | null {
  if (!el.hull || el.hull.length < 6) return null;
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let i = 0; i + 1 < el.hull.length; i += 2) {
    const x = el.hull[i] as number;
    const y = el.hull[i + 1] as number;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      sx += x;
      sy += y;
      n += 1;
    }
  }
  return n >= 3 ? { x: sx / n, y: sy / n } : null;
}

/**
 * Deterministic plan placement and orientation of a linked element from its plan hull
 * (or axis-aligned bounds when no hull is supplied). Symmetric footprints canonicalize
 * their long axis into (-90, 90]; asymmetric hulls orient along their centroid offset so
 * 180° flips are detected too.
 */
export function linkedElementPose(el: LinkedSurfaceElement): LinkedElementPose {
  const [x0, y0, z0, x1, y1, z1] = el.box;
  const frame = linkedPlanFrame(el);
  if (!frame) {
    return {
      center: roundVec({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }),
      baseMm: round(z0),
      topMm: round(z1),
      lengthMm: round(Math.max(0, x1 - x0)),
      widthMm: round(Math.max(0, y1 - y0)),
      rotationDeg: 0,
    };
  }
  let { x: ux, y: uy } = frame.unitDir;
  const isSquare = Math.abs(frame.lengthMm - frame.thicknessMm) <= SAME_MM && (!el.hull || el.hull.length < 6);
  let rotationDeg = 0;
  if (!isSquare) {
    const centroid = hullCentroidOf(el);
    const offsetAlong = centroid ? (centroid.x - frame.center.x) * ux + (centroid.y - frame.center.y) * uy : 0;
    if (Math.abs(offsetAlong) > SAME_MM) {
      if (offsetAlong < 0) {
        ux = -ux;
        uy = -uy;
      }
    } else if (ux < -1e-6 || (Math.abs(ux) <= 1e-6 && uy < 0)) {
      ux = -ux;
      uy = -uy;
    }
    rotationDeg = normalizeAngleDeg((Math.atan2(uy, ux) * 180) / Math.PI);
  }
  return {
    center: roundVec(frame.center),
    baseMm: round(z0),
    topMm: round(z1),
    lengthMm: round(frame.lengthMm),
    widthMm: round(frame.thicknessMm),
    rotationDeg,
  };
}

/** Stable fingerprint of a linked surface element's class, type name, plan outline, height range and angle. */
export function linkedSurfaceFingerprint(el: LinkedSurfaceElement): string {
  const pose = linkedElementPose(el);
  const pts: string[] = [];
  if (el.hull && el.hull.length >= 6) {
    for (let i = 0; i + 1 < el.hull.length; i += 2) {
      const x = el.hull[i] as number;
      const y = el.hull[i + 1] as number;
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push(`${snap(x)},${snap(y)}`);
    }
  }
  if (pts.length < 3) {
    const [x0, y0, , x1, y1] = el.box;
    pts.push(`${snap(x0)},${snap(y0)}`, `${snap(x1)},${snap(y0)}`, `${snap(x1)},${snap(y1)}`, `${snap(x0)},${snap(y1)}`);
  }
  const outline = pts.sort().join(";");
  const angleKey = Math.round(pose.rotationDeg * 2) / 2;
  return fnv(`${el.ifcClass.toUpperCase()}|${(el.typeName ?? "").trim()}|${outline}|${snap(el.box[2])},${snap(el.box[5])}|${angleKey}`);
}

/** Snapshot recorded in `LinkedCopyStamp.snapshot` at copy or sync time. */
export function linkedCopySnapshotOf(el: LinkedSurfaceElement): LinkedCopySnapshot {
  const pose = linkedElementPose(el);
  return {
    center: pose.center,
    baseMm: pose.baseMm,
    topMm: pose.topMm,
    rotationDeg: pose.rotationDeg,
    ifcClass: el.ifcClass.toUpperCase(),
    ...(el.typeName ? { typeName: el.typeName } : {}),
    ...(el.name ? { name: el.name } : {}),
  };
}

/** Full linked-copy stamp (including geometry and classification snapshot) for a linked surface element. */
export function linkedSurfaceCopyStampOf(
  source: Pick<LinkedSurfaceSource, "linkId" | "modelId" | "versionId" | "revision">,
  el: LinkedSurfaceElement,
): LinkedCopyStamp {
  const linkId = source.linkId ?? source.modelId;
  const version = source.revision ?? source.versionId ?? source.modelId;
  return {
    linkId,
    globalId: el.globalId,
    version,
    fingerprint: linkedSurfaceFingerprint(el),
    snapshot: linkedCopySnapshotOf(el),
  };
}

export type LinkedCopyChangeKind = "moved" | "rotated" | "type_changed" | "geometry_changed" | "deleted";
export type LinkedCopyDeltaStatus = "current" | "moved" | "rotated" | "type_changed" | "changed" | "deleted";

export interface LinkedCopyDeltaRow {
  readonly elementId: ElementId;
  readonly kind: string;
  readonly mark?: string;
  readonly typeId?: ElementId;
  readonly linkId: string;
  readonly sourceLabel: string;
  readonly globalId: string;
  readonly recordedVersion: string;
  readonly currentVersion: string;
  readonly currentFingerprint: string | null;
  readonly status: LinkedCopyDeltaStatus;
  readonly changes: readonly LinkedCopyChangeKind[];
  readonly shiftMm: number | null;
  readonly elevationShiftMm: number | null;
  readonly rotationDeltaDeg: number | null;
  readonly previousIfcClass: string | null;
  readonly currentIfcClass: string | null;
  readonly previousTypeName: string | null;
  readonly currentTypeName: string | null;
  readonly currentName: string | null;
  readonly previousSnapshot: LinkedCopySnapshot | null;
  readonly currentPose: LinkedElementPose | null;
  readonly sourceElement: LinkedSurfaceElement | null;
  readonly words: string;
}

export interface LinkedCopyDeltaOptions {
  readonly linkId?: string;
  /** Restrict comparison to these placement ids, for example all placements of one file. */
  readonly linkIds?: ReadonlySet<string>;
  readonly kinds?: readonly string[];
  readonly moveToleranceMm?: number;
  readonly rotateToleranceDeg?: number;
  readonly units?: UnitSystem;
}

export interface LinkedCopyDeltaReport {
  readonly rows: readonly LinkedCopyDeltaRow[];
  readonly total: number;
  readonly current: number;
  readonly moved: number;
  readonly rotated: number;
  readonly typeChanged: number;
  readonly changed: number;
  readonly deleted: number;
  readonly notLoaded: number;
}

const sourceByGlobalIdCache = new WeakMap<LinkedSurfaceSource, ReadonlyMap<string, LinkedSurfaceElement>>();

function sourceElementMap(source: LinkedSurfaceSource): ReadonlyMap<string, LinkedSurfaceElement> {
  let map = sourceByGlobalIdCache.get(source);
  if (!map) {
    const built = new Map<string, LinkedSurfaceElement>();
    for (const el of source.elements) {
      if (!built.has(el.globalId)) built.set(el.globalId, el);
    }
    map = built;
    sourceByGlobalIdCache.set(source, map);
  }
  return map;
}

function findSourceForLink(sources: readonly LinkedSurfaceSource[], linkId: string): LinkedSurfaceSource | null {
  return sources.find((s) => s.linkId === linkId) ?? sources.find((s) => s.modelId === linkId) ?? null;
}

/**
 * Compare every live element carrying a `provenance.linkedCopy` stamp against the currently loaded
 * linked sources, reporting exact move, rotation, type/class change, geometry change, and deletion
 * deltas in O(1) lookup per tracked element.
 */
export function linkedCopyDeltas(
  elements: Elements,
  sources: readonly LinkedSurfaceSource[],
  options: LinkedCopyDeltaOptions = {},
): LinkedCopyDeltaReport {
  const moveTol = options.moveToleranceMm ?? LINKED_COPY_MOVE_TOLERANCE_MM;
  const rotTol = options.rotateToleranceDeg ?? LINKED_COPY_ROTATE_TOLERANCE_DEG;
  const units = options.units ?? "metric";
  const kindFilter = options.kinds ? new Set(options.kinds) : null;

  const rows: LinkedCopyDeltaRow[] = [];
  let total = 0;
  let current = 0;
  let moved = 0;
  let rotated = 0;
  let typeChanged = 0;
  let changed = 0;
  let deleted = 0;
  let notLoaded = 0;

  for (const { el, stamp } of linkedCopiesOf(elements)) {
    if (options.linkId !== undefined && stamp.linkId !== options.linkId) continue;
    if (options.linkIds && !options.linkIds.has(stamp.linkId)) continue;
    if (kindFilter && !kindFilter.has(el.kind)) continue;
    total += 1;

    const source = findSourceForLink(sources, stamp.linkId);
    if (!source) {
      notLoaded += 1;
      continue;
    }

    const currentVersion = source.revision ?? source.versionId ?? source.modelId;
    const target = sourceElementMap(source).get(stamp.globalId) ?? null;
    const mark = "mark" in el && typeof el.mark === "string" && el.mark.length > 0 ? el.mark : undefined;
    const typeId = "typeId" in el && typeof el.typeId === "string" ? (el.typeId as ElementId) : undefined;
    const label = mark ? `${el.kind} ${mark}` : `${el.kind} ${el.id}`;

    if (!target) {
      if (source.partlyRead) {
        notLoaded += 1;
        continue;
      }
      deleted += 1;
      rows.push({
        elementId: el.id,
        kind: el.kind,
        ...(mark ? { mark } : {}),
        ...(typeId ? { typeId } : {}),
        linkId: stamp.linkId,
        sourceLabel: source.label,
        globalId: stamp.globalId,
        recordedVersion: stamp.version,
        currentVersion,
        currentFingerprint: null,
        status: "deleted",
        changes: ["deleted"],
        shiftMm: null,
        elevationShiftMm: null,
        rotationDeltaDeg: null,
        previousIfcClass: stamp.snapshot?.ifcClass ?? null,
        currentIfcClass: null,
        previousTypeName: stamp.snapshot?.typeName ?? null,
        currentTypeName: null,
        currentName: null,
        previousSnapshot: stamp.snapshot ?? null,
        currentPose: null,
        sourceElement: null,
        words: `Linked source ${stamp.globalId} for ${label} was removed in ${source.label}.`,
      });
      continue;
    }

    const currentFingerprint = linkedSurfaceFingerprint(target);
    const currentPose = linkedElementPose(target);
    const prev = stamp.snapshot ?? null;
    const changes: LinkedCopyChangeKind[] = [];
    let planShiftMm: number | null = null;
    let elevationShiftMm: number | null = null;
    let rotationDeltaDeg: number | null = null;

    if (prev) {
      planShiftMm = round(Math.hypot(currentPose.center.x - prev.center.x, currentPose.center.y - prev.center.y), 1);
      elevationShiftMm = round(currentPose.baseMm - prev.baseMm, 1);
      rotationDeltaDeg = linkedAngleDeltaDeg(prev.rotationDeg, currentPose.rotationDeg);
      if (planShiftMm > moveTol || Math.abs(elevationShiftMm) > moveTol) changes.push("moved");
      if (rotationDeltaDeg > rotTol) changes.push("rotated");
      const prevClass = prev.ifcClass.toUpperCase();
      const nextClass = target.ifcClass.toUpperCase();
      const prevType = (prev.typeName ?? "").trim();
      const nextType = (target.typeName ?? "").trim();
      if (prevClass !== nextClass || prevType !== nextType) changes.push("type_changed");
      if (changes.length === 0 && currentFingerprint !== stamp.fingerprint) changes.push("geometry_changed");
    } else if (currentFingerprint !== stamp.fingerprint) {
      changes.push("geometry_changed");
    }

    let status: LinkedCopyDeltaStatus = "current";
    if (changes.includes("type_changed")) {
      status = "type_changed";
      typeChanged += 1;
    } else if (changes.includes("moved")) {
      status = "moved";
      moved += 1;
    } else if (changes.includes("rotated")) {
      status = "rotated";
      rotated += 1;
    } else if (changes.length > 0) {
      status = "changed";
      changed += 1;
    } else {
      current += 1;
    }

    const phrases: string[] = [];
    if (changes.includes("moved")) {
      const dist = planShiftMm !== null && planShiftMm > moveTol ? lengthText(planShiftMm, units) : null;
      const elev = elevationShiftMm !== null && Math.abs(elevationShiftMm) > moveTol ? lengthText(Math.abs(elevationShiftMm), units) : null;
      if (dist && elev) phrases.push(`moved ${dist} in plan and ${elev} vertically`);
      else if (dist) phrases.push(`moved ${dist}`);
      else if (elev) phrases.push(`shifted ${elev} vertically`);
      else phrases.push("moved");
    }
    if (changes.includes("rotated") && rotationDeltaDeg !== null) {
      phrases.push(`rotated ${rotationDeltaDeg}°`);
    }
    if (changes.includes("type_changed")) {
      const fromType = prev?.typeName || prev?.ifcClass || "previous type";
      const toType = target.typeName || target.ifcClass;
      phrases.push(`changed type from "${fromType}" to "${toType}"`);
    }
    if (changes.includes("geometry_changed")) {
      phrases.push("changed geometry");
    }

    const words =
      phrases.length === 0
        ? `Linked source ${stamp.globalId} for ${label} matches ${source.label}.`
        : `Linked source ${stamp.globalId} for ${label} ${phrases.join(", ")} in ${source.label}.`;

    rows.push({
      elementId: el.id,
      kind: el.kind,
      ...(mark ? { mark } : {}),
      ...(typeId ? { typeId } : {}),
      linkId: stamp.linkId,
      sourceLabel: source.label,
      globalId: stamp.globalId,
      recordedVersion: stamp.version,
      currentVersion,
      currentFingerprint,
      status,
      changes,
      shiftMm: planShiftMm,
      elevationShiftMm,
      rotationDeltaDeg,
      previousIfcClass: prev?.ifcClass ?? null,
      currentIfcClass: target.ifcClass.toUpperCase(),
      previousTypeName: prev?.typeName ?? null,
      currentTypeName: target.typeName ?? null,
      currentName: target.name || target.ifcClass,
      previousSnapshot: prev,
      currentPose,
      sourceElement: target,
      words,
    });
  }

  rows.sort((a, b) => a.elementId.localeCompare(b.elementId));
  return { rows, total, current, moved, rotated, typeChanged, changed, deleted, notLoaded };
}
