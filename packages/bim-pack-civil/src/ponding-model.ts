import { areaPlacementMatchesOutline, changesBetween, isLiveElement, measuredPlanRings, readingKinds, recordSlots, recordsOfKinds, slotReaderOf, type BimElement } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import { surfacePointsMm } from "./contours";
import { CIVIL_CLASS } from "./ids";
import { readCivilSite } from "./model";
import { analyzePonding, PONDING_EXCLUDED, proposedSurfacesOverlap, type PondingBasin, type PondingResult, type PondingInput } from "./ponding";
import { decodeGradingRecord, GRADING_SURFACE_KIND, remainsAtCompletion } from "./surfaces";

type Elements = Readonly<Record<string, BimElement>>;
type Immutable<T> = { readonly [K in keyof T]: Immutable<T[K]> };
export const DEFAULT_PONDING_DEPTH_MM = 25;
export interface SurfacePonding {
  readonly surfaceId: string;
  readonly surfaceName: string;
  readonly relatedSurfaceIds: readonly string[];
  readonly atMm: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly result: Immutable<PondingResult>;
}

// Lint and pack reads share this answer. Freeze only the derived data, once
// when publishing it, so a consumer cannot change the next caller's findings.
function freezeReport(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) freezeReport(child);
}

function refused(reason: string, thresholdMm: number): PondingResult {
  return { status: "not-proven", reason, thresholdMm, pockets: [], outlets: [], excludedChecks: [...PONDING_EXCLUDED] };
}

interface Entry {
  readonly record: BimElement;
  readonly name: string;
  readonly input: PondingInput | null;
  readonly reason?: string;
}
const surfaces = new WeakMap<BimElement, Entry>();
function readSurface(record: BimElement): Entry {
  const cached = surfaces.get(record);
  if (cached) return cached;
  const result = decodeGradingRecord(record);
  const name = "name" in record ? record.name : undefined;
  const entry: Entry = result.ok
    ? { record, name: result.surface.name, input: { points: surfacePointsMm(result.surface), faces: result.surface.faces } }
    : { record, name: typeof name === "string" && name ? name : record.id, input: null, reason: result.reason };
  surfaces.set(record, entry);
  return entry;
}

interface Cache {
  readonly dependencies: readonly BimElement[];
  readonly thresholdMm: number;
  readonly values: readonly SurfacePonding[];
}
// One latest answer per first immutable proposed record. Unrelated map edits
// retain identities; added/deleted structures, new surfaces or basin edits miss.
const cachedModel = new WeakMap<BimElement, Cache>();
const isProposal = (el: BimElement): boolean => {
  if (!isLiveElement(el) || String(el.kind) !== GRADING_SURFACE_KIND) return false;
  const role = "role" in el ? el.role : undefined;
  return role !== "existing" && role !== "unassigned";
};
// Planned parts have placeholder coordinates; even a specified rim cannot
// make a not-yet-positioned inlet into a terrain outlet.
const isInlet = (el: BimElement): boolean => isLiveElement(el) && el.kind === "part" && el.planned === undefined && el.classId === CIVIL_CLASS.stormInlet;
const isBasin = (el: BimElement): boolean => isLiveElement(el) && el.kind === "slab" && el.classId === CIVIL_CLASS.basinBase;

const structureKinds = ["part", "slab"];
const isStructure = (el: BimElement): boolean => isInlet(el) || isBasin(el);

// Revisions share a slot table. Keep only a weak reference to the last
// immutable snapshot, never a mutable preview or a whole project history.
const inventories = new WeakMap<object, { snapshot: WeakRef<Elements>; rows: readonly BimElement[] }>();

function drainageStructures(elements: Elements): readonly BimElement[] {
  const source = readingKinds(elements, structureKinds);
  const slots = recordSlots(source);
  const table = slots?.table ?? slotReaderOf(source)?.table;
  const prior = table && inventories.get(table);
  const before = prior?.snapshot.deref();
  let rows: readonly BimElement[];
  if (prior && before) {
    if (source === before) return prior.rows;
    const removed = new Set<BimElement>();
    const added: BimElement[] = [];
    for (const { was, is } of changesBetween(before, source)) {
      if (was && isStructure(was)) removed.add(was);
      if (is && isStructure(is)) added.push(is);
    }
    rows = removed.size || added.length ? prior.rows.filter(el => !removed.has(el)).concat(added) : prior.rows;
  } else {
    rows = recordsOfKinds(source, structureKinds).filter(isStructure);
  }
  if (slots) inventories.set(slots.table, { snapshot: new WeakRef(source), rows });
  return rows;
}

export function readSurfacePonding(elements: Elements, thresholdMm = DEFAULT_PONDING_DEPTH_MM, unavailable?: string): readonly SurfacePonding[] {
  const remains = (el: BimElement) => remainsAtCompletion(elements, el);
  const proposals = recordsOfKinds(elements, [GRADING_SURFACE_KIND]).filter(el => isProposal(el) && remains(el)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const first = proposals[0];
  if (!first) return [];
  // A partial script read must neither use nor populate the full-model cache.
  if (unavailable) return proposals.map(record => ({
    surfaceId: record.id, surfaceName: readSurface(record).name, relatedSurfaceIds: [],
    atMm: null, result: refused(unavailable, thresholdMm),
  }));
  const dependencies = proposals.concat(drainageStructures(elements).filter(remains))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const hit = cachedModel.get(first);
  if (hit && Object.is(hit.thresholdMm, thresholdMm) && hit.dependencies.length === dependencies.length &&
      dependencies.every((el, i) => el === hit.dependencies[i])) return hit.values;
  const entries = proposals.map(readSurface);
  const inletRecords = dependencies.filter(isInlet);
  // Use the native storm reader: rims are project elevations in mm, never
  // substituted with grade or an assumed grate level.
  const inlets = readCivilSite(Object.fromEntries(inletRecords.map(el => [el.id, el]))).structures
    .map(s => ({ id: s.id, x: s.position?.x ?? NaN, y: s.position?.y ?? NaN, rimMm: s.rim === null ? null : to(s.rim, "mm") }));
  const basins: PondingBasin[] = [];
  const basinExclusions: string[] = [];
  for (const el of dependencies.filter(isBasin)) {
    const rings = measuredPlanRings(el);
    // The solver takes a single outline. Holes or malformed outlines must
    // never make an unintended pocket exempt.
    const mismatchedPlacement = el.kind === "slab" && el.placement?.kind === "area" && !areaPlacementMatchesOutline(el.outline, el.placement);
    if (!rings || rings.holes.length > 0 || mismatchedPlacement) { basinExclusions.push(`Basin ${el.id} has unsupported holes or outline; intent not applied.`); continue; }
    basins.push({ id: el.id, outline: rings.outline });
  }

  const conflicts = new Map<Entry, Entry[]>();
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
    const a = entries[i], b = entries[j];
    if (!a || !b) continue;
    // A malformed proposed record has unknown footprint. It cannot establish
    // non-overlap against any other proposal.
    const overlap = a.input && b.input ? proposedSurfacesOverlap(a.input, b.input) : null;
    if (overlap !== false) {
      conflicts.set(a, [...(conflicts.get(a) ?? []), b]);
      conflicts.set(b, [...(conflicts.get(b) ?? []), a]);
    }
  }
  const duplicateDependencies = new Set(dependencies.map(el => el.id)).size !== dependencies.length;
  const values = entries.map((entry): SurfacePonding => {
    const other = conflicts.get(entry) ?? [];
    const overlapReason = other.length ? `Proposed surfaces ${entry.name} and ${other.map(e => e.name).join(", ")} overlap or non-overlap is not proven.` : undefined;
    const reason = [entry.reason, overlapReason, duplicateDependencies ? "Duplicate surface, inlet or basin identity." : undefined].filter(Boolean).join(" ") || undefined;
    const result = reason || !entry.input || !Number.isFinite(thresholdMm) || thresholdMm < 0
      ? refused(reason ?? "Ponding depth choice must be a finite non-negative number in mm.", thresholdMm)
      : analyzePonding({ ...entry.input, inlets, basins, thresholdMm });
    return {
      surfaceId: entry.record.id,
      surfaceName: entry.name,
      relatedSurfaceIds: other.map(e => e.record.id),
      atMm: entry.input?.points[0] ?? null,
      result: { ...result, excludedChecks: [...result.excludedChecks, ...basinExclusions] },
    };
  });
  freezeReport(values);
  cachedModel.set(first, { dependencies, thresholdMm, values });
  return values;
}
