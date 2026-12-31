import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import { ANALYSIS_RESULT_KIND, analysisResultStatus, analysisResultWords, readAnalysisResult, type AnalysisResultElement } from "../analysis/result-record";
import { canonicalJson } from "../canonical";
import { addMoney, convert, isCurrencyCode, measure, multiplyMoney, unitAllowed, zeroMoney, type Measure, type MoneyAmount, type UnitCode } from "@permitzip/bim-units";
import { existingPhaseReader } from "../cost/phase-work";
import type { PricedTakeoff } from "../cost/price";
import { IFC_IMPORT_KIND } from "../import/import-record";
import { organizationOf } from "../organization/model";
import { activePackSet, withDefaultModelStatePacks } from "../packs/scope";
import { packSetReadsRecorded, type PackSet } from "../packs/set";
import { carryRevision, registerRevisionCarry } from "../revision-carry";
import { storedField } from "../stored-record";
import { draftElements, elementsOfKind, elementValues, freezeElements, isLiveElement, recordsOfKinds } from "../store";
import { elementLevel } from "../surfaces/faces";
import type { BimElement, ModelState, Revision } from "../types";
import { designMetricsCarbonChange, type DesignMetricsCarbon } from "./carbon";
import { measureElement, measureRuleFor } from "./measure";
import { elementsToRemeasure, warmReaders } from "./readers";

/**
 * Live design metrics (#2295): gross floor area by use and by level, element
 * counts by kind and, when the reader binds a cost basis in their session, a
 * cost. One read behind the editor's metrics strip, the script kit and the
 * live sheet, so the three can't disagree.
 *
 * Built once per element record, pack set and use key, then carried to each
 * next revision through the revision carry: only the floors an edit touched,
 * the floors whose measure reads a touched record (`readers.ts`) and, when a
 * level changed, every floor are measured again. The other floors' shares are
 * kept in layers (as the takeoff keeps its lines) and the totals move by the
 * difference. A different pack set or use key builds afresh. Areas are summed
 * in whole mm², so an edit and its undo give back the same totals exactly.
 *
 * A floor is a slab its measure rule counts as floor area (the takeoff's and
 * the pro forma's rule). Its use is the text of its use value (default
 * `struct.occupancy`). A floor with no use is counted in the gross area and
 * listed under `untagged`, never given a use or a cost. A floor whose outline
 * gives no area is listed under `notMeasured`, never counted as zero. A floor
 * demolished in a phase is listed under `demolished` and left out. A floor
 * that was there before the job (the Existing phase, or one before it) counts
 * in every area and is listed under `existing`: rates per area don't price it,
 * the rule the pro forma and `cost.price` follow. Cost assumptions are the
 * reader's own: they are never written to the model.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const DESIGN_METRICS_DEFAULT_USE_KEY = "struct.occupancy";
/** At most this many element ids ride in one listed group. The count is always whole. */
export const DESIGN_METRICS_MAX_IDS = 50;

export interface DesignMetricsOptions {
  /** Value key that holds a floor's use. Absent: `struct.occupancy`. */
  readonly occupancyKey?: string;
}

/** The part of an area that was there before the job: counted, and not work to price. */
export interface DesignMetricsExisting {
  readonly area: Measure;
  readonly floors: number;
}

export interface DesignMetricsUseLine {
  readonly use: string;
  readonly area: Measure;
  readonly floors: number;
  /** The part of `area` and `floors` that was there before the job. */
  readonly existing: DesignMetricsExisting;
}

export interface DesignMetricsLevelLine {
  /** Null for floors on no level. */
  readonly levelId: string | null;
  /** The level's name now; null when the floor is on no level, or the level is gone. */
  readonly level: string | null;
  readonly area: Measure;
  readonly floors: number;
}

/** Floors listed apart: how many, up to 50 of their ids (sorted) and what it means, in words. */
export interface DesignMetricsListed {
  readonly count: number;
  readonly area: Measure;
  readonly elementIds: readonly string[];
  readonly message: string;
}

export interface DesignMetrics {
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly occupancyKey: string;
  readonly grossArea: {
    /** Every measured floor still standing, with or without a use. */
    readonly total: Measure;
    readonly floors: number;
    readonly byUse: readonly DesignMetricsUseLine[];
    /** Floors with no use: in the total and by level, never by use. */
    readonly untagged: DesignMetricsListed & { readonly existing: DesignMetricsExisting };
    readonly byLevel: readonly DesignMetricsLevelLine[];
    /** Floors there before the job (the Existing phase, or one before it): in every area above, with no cost from rates and no embodied carbon. */
    readonly existing: DesignMetricsListed;
  };
  /** Floors whose outline gives no area: named, not counted as zero. Their area reads 0 because it is unknown. */
  readonly notMeasured: DesignMetricsListed;
  /** Floors demolished in a phase: left out of every figure. */
  readonly demolished: DesignMetricsListed;
  readonly counts: { readonly total: number; readonly byKind: Readonly<Record<string, number>> };
}

/* ------------------------------------------------------------------ index */

type FloorState = "counted" | "no_use" | "no_area";

interface FloorShare {
  readonly state: FloorState;
  readonly levelId: string | null;
  readonly use: string | null;
  /** Whole mm²; 0 unless counted or no_use. */
  readonly mm2: number;
  /** The stored phase ids, resolved against the phases when read. */
  readonly createdRaw: string | null;
  readonly demolishedRaw: string | null;
}

interface Layer {
  readonly parent: Layer | null;
  readonly own: ReadonlyMap<string, FloorShare | null>;
  readonly depth: number;
}

interface Bucket {
  readonly state: FloorState;
  readonly levelId: string | null;
  readonly use: string | null;
  readonly createdRaw: string | null;
  readonly demolishedRaw: string | null;
  readonly mm2: number;
  readonly floors: number;
}

interface MetricsIndex {
  readonly set: PackSet;
  readonly key: string;
  readonly shares: Layer;
  readonly buckets: ReadonlyMap<string, Bucket>;
  readonly kinds: ReadonlyMap<string, number>;
  readonly total: number;
}

const MAX_DEPTH = 32;
const MM2_PER_M2 = 1_000_000;
const indexes = new WeakMap<Elements, Map<string, MetricsIndex>>();
const reads = new WeakMap<Elements, Map<string, { readonly set: PackSet; readonly core: DesignMetricsCore }>>();

/** How much work the index did, for tests and budgets: full builds, carried revisions and floors measured. */
const work = { builds: 0, carries: 0, floorsMeasured: 0 };
export function designMetricsWork(): { readonly builds: number; readonly carries: number; readonly floorsMeasured: number } {
  return { ...work };
}

function shareOf(layer: Layer, id: string): FloorShare | null {
  for (let l: Layer | null = layer; l; l = l.parent) if (l.own.has(id)) return l.own.get(id) ?? null;
  return null;
}

function fold(layer: Layer): Layer {
  const chain: Layer[] = [];
  for (let l: Layer | null = layer; l; l = l.parent) chain.push(l);
  const own = new Map<string, FloorShare | null>();
  for (let i = chain.length - 1; i >= 0; i--) for (const [k, v] of chain[i]?.own ?? []) own.set(k, v);
  for (const [k, v] of own) if (v === null) own.delete(k);
  return { parent: null, own, depth: 0 };
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function useOf(el: BimElement, key: string): string | null {
  const v = storedField(el, "values");
  return typeof v === "object" && v !== null && !Array.isArray(v) ? text((v as Readonly<Record<string, unknown>>)[key]) : null;
}

/** The floor share of one element, or null when it is no floor. Same rule as `isFloorAreaSlab`, in the index's set. */
function floorShare(elements: Elements, el: BimElement, set: PackSet, key: string): FloorShare | null {
  if (el.kind !== "slab" || measureRuleFor(elements, el, set)?.countsAsFloorArea === false) return null;
  work.floorsMeasured++;
  const m2 = measureElement(elements, el, set)?.values["qto.area"];
  const levelId = elementLevel(elements, el)?.id ?? null;
  const use = useOf(el, key);
  const createdRaw = typeof el.phaseCreated === "string" && el.phaseCreated !== "" ? el.phaseCreated : null;
  const demolishedRaw = typeof el.phaseDemolished === "string" && el.phaseDemolished !== "" ? el.phaseDemolished : null;
  if (m2 === undefined || !(m2 > 0)) return { state: "no_area", levelId, use, mm2: 0, createdRaw, demolishedRaw };
  return { state: use === null ? "no_use" : "counted", levelId, use, mm2: Math.round(m2 * MM2_PER_M2), createdRaw, demolishedRaw };
}

function bucketKey(s: FloorShare): string {
  return [s.state, s.levelId ?? "", s.use ?? "", s.createdRaw ?? "", s.demolishedRaw ?? ""].join("\u0000");
}

function applyShare(buckets: Map<string, Bucket>, s: FloorShare | null, sign: 1 | -1): void {
  if (!s) return;
  const k = bucketKey(s);
  const prior = buckets.get(k);
  const floors = (prior?.floors ?? 0) + sign;
  if (floors <= 0) buckets.delete(k);
  else buckets.set(k, { state: s.state, levelId: s.levelId, use: s.use, createdRaw: s.createdRaw, demolishedRaw: s.demolishedRaw, mm2: (prior?.mm2 ?? 0) + sign * s.mm2, floors });
}

function applyKind(kinds: Map<string, number>, el: BimElement | undefined, sign: 1 | -1): void {
  if (!el) return;
  const n = (kinds.get(el.kind) ?? 0) + sign;
  if (n <= 0) kinds.delete(el.kind);
  else kinds.set(el.kind, n);
}

function build(elements: Elements, set: PackSet, key: string): MetricsIndex {
  work.builds++;
  const own = new Map<string, FloorShare | null>();
  const buckets = new Map<string, Bucket>();
  const kinds = new Map<string, number>();
  let total = 0;
  for (const el of elementValues(elements)) {
    if (String(el.kind) === IFC_IMPORT_KIND) continue; // A note about an import, not an element.
    total++;
    applyKind(kinds, el, 1);
    const s = floorShare(elements, el, set, key);
    if (!s) continue;
    own.set(el.id, s);
    applyShare(buckets, s, 1);
  }
  // The readers index carries with each revision once built: build it now, so the first edit doesn't.
  warmReaders(elements, set);
  return { set, key, shares: { parent: null, own, depth: 0 }, buckets, kinds, total };
}

function derive(index: MetricsIndex, from: Elements, to: Elements, changedIds: readonly string[]): MetricsIndex {
  work.carries++;
  const buckets = new Map(index.buckets);
  const kinds = new Map(index.kinds);
  let total = index.total;
  let levels = false;
  for (const id of changedIds) {
    const was = from[id];
    const now = to[id];
    if (was === now || String((now ?? was)?.kind) === IFC_IMPORT_KIND) continue;
    if (was) total--;
    if (now) total++;
    applyKind(kinds, was, -1);
    applyKind(kinds, now, 1);
    if (was?.kind === "level" || now?.kind === "level") levels = true;
  }
  const dirty = elementsToRemeasure(from, to, changedIds, index.set);
  // A floor's level can follow a level's name (its partition): any level edit re-reads every floor's level.
  if (levels) for (const slab of elementsOfKind(to, "slab")) dirty.add(slab.id);
  const own = new Map<string, FloorShare | null>();
  for (const id of dirty) {
    const was = shareOf(index.shares, id);
    const el = to[id];
    const now = el ? floorShare(to, el, index.set, index.key) : null;
    if (was === null && now === null) continue;
    if (was && now && bucketKey(was) === bucketKey(now) && was.mm2 === now.mm2) {
      own.set(id, now);
      continue;
    }
    applyShare(buckets, was, -1);
    applyShare(buckets, now, 1);
    own.set(id, now);
  }
  const layer: Layer = { parent: index.shares, own, depth: index.shares.depth + 1 };
  return { set: index.set, key: index.key, shares: layer.depth > MAX_DEPTH ? fold(layer) : layer, buckets, kinds, total };
}

function indexFor(elements: Elements, key: string): MetricsIndex {
  const set = activePackSet();
  if (packSetReadsRecorded()) return build(elements, set, key);
  let byKey = indexes.get(elements);
  if (!byKey) indexes.set(elements, (byKey = new Map<string, MetricsIndex>()));
  let index = byKey.get(key);
  if (!index || index.set !== set) {
    index = build(elements, set, key);
    byKey.set(key, index);
  }
  return index;
}

/** Make `to`'s index from `from`'s, for each use key read on `from`. No-op when nothing read `from`. */
export function carryDesignMetrics(from: Elements, to: Elements, changedIds: readonly string[]): void {
  const byKey = indexes.get(from);
  if (!byKey || from === to || packSetReadsRecorded()) return;
  let next = indexes.get(to);
  if (!next) indexes.set(to, (next = new Map<string, MetricsIndex>()));
  for (const [key, index] of byKey) if (!next.has(key)) next.set(key, derive(index, from, to, changedIds));
}

registerRevisionCarry("qto.design-metrics", (from, to, changedIds) => carryDesignMetrics(from, to, changedIds));

/* ------------------------------------------------------------------- read */

type DesignMetricsCore = Omit<DesignMetrics, "basis">;

const area = (mm2: number): Measure => measure("area", mm2 / MM2_PER_M2, "m2");
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A problem with the options, in words, or null. Empty and omitted differ: an empty key is refused. */
export function designMetricsOptionsProblem(options: unknown): string | null {
  if (options === undefined) return null;
  if (options === null || typeof options !== "object" || Array.isArray(options)) return "give the options as an object ({ occupancyKey })";
  const unknown = Object.keys(options).filter((k) => k !== "occupancyKey");
  if (unknown.length) return `${unknown.join(", ")} isn't an option; the one option is occupancyKey`;
  const k = (options as DesignMetricsOptions).occupancyKey;
  if (k !== undefined && (typeof k !== "string" || k.trim() === "")) return "occupancyKey is the value key that holds a floor's use, such as struct.occupancy";
  return null;
}

/** Up to 50 ids, sorted, of the floors in buckets that `pick` takes. Reads each floor's share once: only for groups that have floors. */
function listedIds(elements: Elements, index: MetricsIndex, pick: (s: FloorShare) => boolean): string[] {
  const ids: string[] = [];
  for (const slab of elementsOfKind(elements, "slab")) {
    const s = shareOf(index.shares, slab.id);
    if (s && pick(s)) ids.push(slab.id);
  }
  return ids.sort(cmp).slice(0, DESIGN_METRICS_MAX_IDS);
}

/** The metrics of a record in the pack set in force. Hosts with a model state call `designMetrics`. */
export function designMetricsOf(elements: Elements, options: DesignMetricsOptions = {}): DesignMetricsCore {
  const problem = designMetricsOptionsProblem(options);
  if (problem) throw new Error(`design metrics: ${problem}.`);
  const key = options.occupancyKey?.trim() ?? DESIGN_METRICS_DEFAULT_USE_KEY;
  const set = activePackSet();
  let byKey = reads.get(elements);
  const hit = byKey?.get(key);
  if (hit && hit.set === set && !packSetReadsRecorded()) return hit.core;
  const index = indexFor(elements, key);
  // The phases are read only when some floor names one that needs them.
  let org: ReturnType<typeof organizationOf> | null = null;
  let existingPhase: ReturnType<typeof existingPhaseReader> | null = null;
  const isExisting = (raw: string | null): boolean => (existingPhase ??= existingPhaseReader(elements))(raw);
  // A stored demolition phase counts while that phase is live (as `phaseDemolishedOf` reads it).
  const demolished = (raw: string | null): boolean => raw !== null && (org ??= organizationOf({ elements, connections: [] })).phaseIndex.has(raw);

  let total = 0;
  let floors = 0;
  const byUse = new Map<string, { mm2: number; floors: number; existingMm2: number; existingFloors: number }>();
  const byLevel = new Map<string, { mm2: number; floors: number }>();
  const untagged = { mm2: 0, floors: 0, existingMm2: 0, existingFloors: 0 };
  const before = { mm2: 0, floors: 0 };
  const notMeasured = { floors: 0 };
  const gone = { mm2: 0, floors: 0 };
  for (const b of index.buckets.values()) {
    if (demolished(b.demolishedRaw)) {
      gone.mm2 += b.mm2;
      gone.floors += b.floors;
      continue;
    }
    if (b.state === "no_area") {
      notMeasured.floors += b.floors;
      continue;
    }
    total += b.mm2;
    floors += b.floors;
    const lk = b.levelId ?? "";
    const l = byLevel.get(lk) ?? { mm2: 0, floors: 0 };
    l.mm2 += b.mm2;
    l.floors += b.floors;
    byLevel.set(lk, l);
    const u = b.state === "no_use" || b.use === null ? untagged : byUse.get(b.use) ?? { mm2: 0, floors: 0, existingMm2: 0, existingFloors: 0 };
    u.mm2 += b.mm2;
    u.floors += b.floors;
    if (isExisting(b.createdRaw)) {
      u.existingMm2 += b.mm2;
      u.existingFloors += b.floors;
      before.mm2 += b.mm2;
      before.floors += b.floors;
    }
    if (u !== untagged && b.use !== null) byUse.set(b.use, u);
  }

  const levelName = (id: string): string | null => {
    const el = id ? elements[id] : undefined;
    return el?.kind === "level" ? el.name : null;
  };
  const levelElevation = (id: string): number => {
    const el = id ? elements[id] : undefined;
    return el?.kind === "level" ? el.elevationMm : Number.POSITIVE_INFINITY;
  };
  const ids = (pick: (s: FloorShare) => boolean, count: number): string[] => (count > 0 ? listedIds(elements, index, pick) : []);
  const s = (n: number): string => (n === 1 ? "" : "s");
  const core: DesignMetricsCore = {
    occupancyKey: key,
    grossArea: {
      total: area(total),
      floors,
      byUse: [...byUse].sort((a, b) => cmp(a[0], b[0])).map(([use, v]) => ({ use, area: area(v.mm2), floors: v.floors, existing: { area: area(v.existingMm2), floors: v.existingFloors } })),
      untagged: {
        count: untagged.floors,
        area: area(untagged.mm2),
        elementIds: ids((x) => x.state === "no_use" && !demolished(x.demolishedRaw), untagged.floors),
        message: untagged.floors
          ? `${untagged.floors} floor${s(untagged.floors)} ${untagged.floors === 1 ? "has" : "have"} no use (${key}): counted in the gross area, not by use, and not priced. Tag each floor with its use.`
          : `Every measured floor has a use (${key}).`,
        existing: { area: area(untagged.existingMm2), floors: untagged.existingFloors },
      },
      byLevel: [...byLevel]
        .sort((a, b) => levelElevation(a[0]) - levelElevation(b[0]) || cmp(a[0], b[0]))
        .map(([id, v]) => ({ levelId: id === "" ? null : id, level: levelName(id), area: area(v.mm2), floors: v.floors })),
      existing: {
        count: before.floors,
        area: area(before.mm2),
        elementIds: ids((x) => x.state !== "no_area" && !demolished(x.demolishedRaw) && isExisting(x.createdRaw), before.floors),
        message: before.floors
          ? `${before.floors} floor${s(before.floors)} ${before.floors === 1 ? "was" : "were"} there before the job (in the Existing phase or an earlier one): counted in the gross area, with no new cost or embodied carbon.`
          : "No floor was there before the job.",
      },
    },
    notMeasured: {
      count: notMeasured.floors,
      area: area(0),
      elementIds: ids((x) => x.state === "no_area" && !demolished(x.demolishedRaw), notMeasured.floors),
      message: notMeasured.floors
        ? `${notMeasured.floors} floor${s(notMeasured.floors)} ${notMeasured.floors === 1 ? "gives" : "give"} no area from ${notMeasured.floors === 1 ? "its" : "their"} outline, so ${notMeasured.floors === 1 ? "it is" : "they are"} left out of the area, not counted as zero. Check the outline.`
        : "Every floor gives an area.",
    },
    demolished: {
      count: gone.floors,
      area: area(gone.mm2),
      elementIds: ids((x) => demolished(x.demolishedRaw), gone.floors),
      message: gone.floors ? `${gone.floors} floor${s(gone.floors)} ${gone.floors === 1 ? "is" : "are"} demolished in a phase and left out.` : "No floor is demolished.",
    },
    counts: { total: index.total, byKind: Object.fromEntries([...index.kinds].sort((a, b) => cmp(a[0], b[0]))) },
  };
  if (packSetReadsRecorded()) return core;
  if (!byKey) reads.set(elements, (byKey = new Map<string, { readonly set: PackSet; readonly core: DesignMetricsCore }>()));
  byKey.set(key, { set, core });
  return core;
}

/** The live design metrics of a model state, in its own add-ons. Reads the whole record: a host with a slice must refuse first. */
export function designMetrics(model: Pick<ModelState, "modelId" | "revision" | "elements" | "connections" | "settings">, options: DesignMetricsOptions = {}): DesignMetrics {
  return withDefaultModelStatePacks(model, () => ({ basis: { modelId: model.modelId, revision: model.revision }, ...designMetricsOf(model.elements, options) }));
}

/**
 * Reconstruct a saved revision's model state and design metrics from the
 * current model plus only the ids that changed between `history.revision` and
 * `model.revision` (from `changed_between` + `state_at`). Uses structural
 * sharing (`draftElements` + `carryRevision`) so it stays O(|changedIds|)
 * without scanning the whole model.
 */
export interface DesignMetricsHistoryInput {
  readonly revision: number;
  readonly changedIds: readonly string[];
  /** Each changed id's record at `revision`, or `null` if it did not exist then. */
  readonly before: Readonly<Record<string, BimElement | null>>;
}

export function designMetricsAtHistory(
  model: ModelState,
  history: DesignMetricsHistoryInput,
  options: DesignMetricsOptions = {},
): { readonly model: ModelState; readonly metrics: DesignMetrics } {
  if (!Number.isSafeInteger(history.revision) || history.revision < 0) {
    throw new Error(`design metrics history: revision ${String(history.revision)} is not a valid revision.`);
  }
  if (history.revision > model.revision) {
    throw new Error(`design metrics history: revision ${history.revision} is newer than this model (r${model.revision}).`);
  }
  if (history.changedIds.length === 0) {
    const same: ModelState = { ...model, revision: history.revision as Revision };
    return { model: same, metrics: designMetrics(same, options) };
  }
  // Ensure the current model's incremental indexes are warm so carrying backwards is O(|changedIds|).
  designMetrics(model, options);
  const draft = draftElements(model.elements);
  for (const id of history.changedIds) {
    if (!Object.hasOwn(history.before, id)) {
      throw new Error(`design metrics history: missing saved record for ${id} at r${history.revision}.`);
    }
    const prev = history.before[id];
    if (prev === null || prev === undefined) delete draft[id];
    else draft[id] = prev;
  }
  const savedElements = freezeElements(draft);
  carryRevision(model.elements, savedElements, history.changedIds);
  const savedModel: ModelState = { ...model, revision: history.revision as Revision, elements: savedElements };
  return { model: savedModel, metrics: designMetrics(savedModel, options) };
}

/* ----------------------------------------------------------------- energy */

export interface DesignMetricsEnergyValue {
  readonly value: number;
  readonly unit: string;
}

export type DesignMetricsEnergy =
  | { readonly state: "none"; readonly message: string }
  | {
      readonly state: "recorded";
      /** `"current"` when every watched input still matches the run's fingerprint; `"stale"` after any watched input changes. */
      readonly freshness: "current" | "stale";
      readonly recordId: string;
      readonly subjectId: string;
      readonly analysis: string;
      readonly engine: string;
      readonly engineVersion: string;
      readonly ranAt: string;
      readonly sourceWords: string;
      readonly siteEui: DesignMetricsEnergyValue | null;
      readonly annualEnergy: DesignMetricsEnergyValue | null;
      readonly message: string;
    };

const EUI_QUANTITIES = new Set<string>(["site_eui", "eui"]);
const ANNUAL_ENERGY_QUANTITIES = new Set<string>(["annual_energy", "total_site_energy", "site_energy"]);

function pickEnergyValue(result: AnalysisResultElement, quantities: ReadonlySet<string>): DesignMetricsEnergyValue | null {
  for (const v of result.values) {
    if (quantities.has(v.quantity) && v.value !== null && Number.isFinite(v.value)) {
      return { value: v.value, unit: v.unit };
    }
  }
  return null;
}

function isEnergyResult(result: AnalysisResultElement): boolean {
  if (pickEnergyValue(result, EUI_QUANTITIES) !== null || pickEnergyValue(result, ANNUAL_ENERGY_QUANTITIES) !== null) return true;
  return result.analysis === "energy.annual" || result.analysis.startsWith("energy.");
}

/**
 * Latest recorded energy simulation result on the model, with explicit
 * freshness checked against the model's current watched inputs via
 * `analysisResultStatus`. Reads only `analysis_result` records (indexed) and
 * never invokes a solver synchronously.
 */
export function designMetricsEnergy(model: Pick<ModelState, "elements">): DesignMetricsEnergy {
  const candidates: AnalysisResultElement[] = [];
  for (const el of recordsOfKinds(model.elements, [ANALYSIS_RESULT_KIND])) {
    if (!isLiveElement(el)) continue;
    const parsed = readAnalysisResult(el);
    if (parsed && isEnergyResult(parsed)) candidates.push(parsed);
  }
  if (candidates.length === 0) {
    return {
      state: "none",
      message: "No recorded energy run on this model. Energy simulations run off the edit path; save an energy run to track site EUI here.",
    };
  }
  // Prefer results that report site EUI, then newest `ranAt`, then stable record id.
  candidates.sort((a, b) => {
    const aHas = pickEnergyValue(a, EUI_QUANTITIES) !== null ? 1 : 0;
    const bHas = pickEnergyValue(b, EUI_QUANTITIES) !== null ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    if (a.ranAt !== b.ranAt) return a.ranAt < b.ranAt ? 1 : -1;
    return cmp(a.id, b.id);
  });
  const latest = candidates[0];
  if (!latest) {
    return {
      state: "none",
      message: "No recorded energy run on this model. Energy simulations run off the edit path; save an energy run to track site EUI here.",
    };
  }
  const status = analysisResultStatus(model, latest);
  const freshness = status === "current" ? "current" : "stale";
  const siteEui = pickEnergyValue(latest, EUI_QUANTITIES);
  const annualEnergy = pickEnergyValue(latest, ANNUAL_ENERGY_QUANTITIES);
  const sourceWords = analysisResultWords(latest);
  return {
    state: "recorded",
    freshness,
    recordId: latest.id,
    subjectId: latest.subjectId,
    analysis: latest.analysis,
    engine: latest.engine,
    engineVersion: latest.engineVersion,
    ranAt: latest.ranAt,
    sourceWords,
    siteEui,
    annualEnergy,
    message:
      freshness === "current"
        ? `Matches current watched model inputs (${sourceWords}).`
        : `Stale: watched envelope, space, or building inputs changed since this run (${sourceWords}). Re-run simulation to refresh.`,
  };
}

/* ------------------------------------------------------------------- cost */

/** A cost per area for each use: the same shape as a pro forma's `uses[use].hardCost`. */
export interface DesignMetricsRates {
  readonly currency: string;
  readonly uses: Readonly<Record<string, { readonly hardCost?: { readonly amount: MoneyAmount; readonly per: string } }>>;
}

/** What a reader bound in their session: their rates per area, or a priced takeoff from a price list they may read. Never stored. */
export type DesignMetricsCostBasis = { readonly rates: DesignMetricsRates } | { readonly priced: PricedTakeoff };

export interface DesignMetricsCostUseLine {
  readonly use: string;
  /** The area priced: what the job builds, without floors that were there before it. */
  readonly area: Measure;
  readonly rate: { readonly amount: MoneyAmount; readonly per: string };
  readonly amount: MoneyAmount;
}

export interface DesignMetricsUnpriced {
  /** Stable pricing identity, independent of the label or order of display. */
  readonly identity?: string;
  /** The use, or the price list's group, that has no price. */
  readonly what: string;
  readonly reason: string;
  readonly elementCount?: number;
}

export type DesignMetricsCost =
  | { readonly state: "not_bound"; readonly message: string }
  | {
      readonly state: "priced";
      readonly from: "rates" | "price_list";
      /** Price list and rate snapshot or per-use rates. Empty if the snapshot was unavailable. */
      readonly basisKey: string;
      readonly currency: string;
      /** The priced lines added. Never includes what has no price. */
      readonly total: MoneyAmount;
      readonly coverage: "complete" | "partial" | "unpriced";
      readonly byUse: readonly DesignMetricsCostUseLine[];
      readonly unpriced: readonly DesignMetricsUnpriced[];
      readonly message: string;
    };

/** A problem with the rates, in words, or null. */
export function designMetricsRatesProblem(rates: unknown): string | null {
  if (rates === null || typeof rates !== "object" || Array.isArray(rates)) return "rates are { currency, uses: { residential: { hardCost: { amount, per: \"ft2\" } } } }";
  const r = rates as DesignMetricsRates;
  const extra = Object.keys(r).filter((k) => k !== "currency" && k !== "uses");
  if (extra.length) return `${extra.join(", ")} isn't part of the rates; give currency and uses`;
  if (typeof r.currency !== "string" || !isCurrencyCode(r.currency)) return "currency is a three-letter code such as USD";
  if (r.uses === null || typeof r.uses !== "object" || Array.isArray(r.uses)) return "uses names each use tag and its hardCost";
  for (const [use, u] of Object.entries(r.uses)) {
    if (use.trim() === "") return "a use tag can't be empty";
    if (u === null || typeof u !== "object" || Array.isArray(u)) return `uses["${use}"] is { hardCost: { amount, per } }`;
    const more = Object.keys(u).filter((k) => k !== "hardCost" && k !== "label");
    if (more.length) return `uses["${use}"].${more[0]} isn't read here; give hardCost`;
    const h = u.hardCost;
    if (h === undefined) continue;
    if (h === null || typeof h !== "object" || !h.amount || typeof h.amount !== "object") return `uses["${use}"].hardCost is { amount, per }`;
    if (!Number.isSafeInteger(h.amount.minor) || h.amount.minor < 0) return `uses["${use}"].hardCost.amount is a whole, positive number of minor units`;
    if (h.amount.currency !== r.currency) return `uses["${use}"].hardCost is in ${String(h.amount.currency)}, not ${r.currency}`;
    if (typeof h.per !== "string" || !unitAllowed("area", h.per)) return `uses["${use}"].hardCost.per is an area unit such as ft2 or m2`;
  }
  return null;
}

function ratesKey(r: DesignMetricsRates): string {
  const uses = Object.keys(r.uses).sort(cmp).map((u) => {
    const h = r.uses[u]?.hardCost;
    return [u, h?.amount.minor, h?.per];
  });
  return `rates:${sha384Digest(utf8Bytes(canonicalJson([r.currency, uses])))}`;
}

/** What the job builds of an area, worked in the whole mm² both parts were summed in, so no rounding slips into the cost. */
function newArea(whole: Measure, existing: DesignMetricsExisting): Measure {
  return area(Math.round(whole.value * MM2_PER_M2) - Math.round(existing.area.value * MM2_PER_M2));
}

/**
 * The cost of the metrics under what the reader bound; `not_bound`, in words, when nothing is.
 * Rates per area price what the job builds: a floor that was there before it has no cost and needs no rate.
 */
export function designMetricsCost(metrics: Pick<DesignMetrics, "grossArea">, basis: DesignMetricsCostBasis | undefined): DesignMetricsCost {
  if (basis === undefined) return { state: "not_bound", message: "No cost basis is bound in this session, so there is no cost. Bind your rates per area or a price list you may read." };
  if ("priced" in basis) return costFromPriced(basis.priced);
  const problem = designMetricsRatesProblem(basis.rates);
  if (problem) throw new Error(`design metrics cost: ${problem}.`);
  const r = basis.rates;
  const byUse: DesignMetricsCostUseLine[] = [];
  const unpriced: DesignMetricsUnpriced[] = [];
  let total = zeroMoney(r.currency);
  for (const line of metrics.grossArea.byUse) {
    const floors = line.floors - line.existing.floors;
    if (floors <= 0) continue;
    const h = r.uses[line.use]?.hardCost;
    if (!h) {
      unpriced.push({ identity: `use:${line.use}`, what: line.use, reason: r.uses[line.use] ? "its rates give no hardCost" : "the rates name no cost for this use", elementCount: floors });
      continue;
    }
    const built = newArea(line.area, line.existing);
    const amount = multiplyMoney(h.amount, convert(built.value, "m2", h.per as UnitCode));
    total = addMoney(total, amount);
    byUse.push({ use: line.use, area: built, rate: { amount: h.amount, per: h.per }, amount });
  }
  const untagged = metrics.grossArea.untagged;
  const untaggedNew = untagged.count - untagged.existing.floors;
  if (untaggedNew > 0) unpriced.push({ identity: "untagged", what: "floors with no use", reason: "a floor needs a use to take a rate", elementCount: untaggedNew });
  const coverage = unpriced.length === 0 ? "complete" : byUse.length === 0 ? "unpriced" : "partial";
  const n = metrics.grossArea.existing.count;
  const left = n > 0 ? ` ${n} floor${n === 1 ? " was" : "s were"} there before the job and ${n === 1 ? "adds" : "add"} no cost.` : "";
  const words = coverage !== "complete"
    ? `${unpriced.length} use${unpriced.length === 1 ? " has" : "s have"} no price: the total leaves ${unpriced.length === 1 ? "it" : "them"} out, never as zero.`
    : n > 0 && byUse.length === 0 ? "The job builds no floor, so there is nothing to price." : "Every use is priced with your rates.";
  return { state: "priced", from: "rates", basisKey: ratesKey(r), currency: r.currency, total, coverage, byUse, unpriced, message: words + left };
}

function costFromPriced(p: PricedTakeoff): DesignMetricsCost {
  const unpriced: DesignMetricsUnpriced[] = [
    ...p.unpriced.map((u) => ({ identity: canonicalJson(["unpriced", u.takeoffKey, u.work, u.system, u.code, u.measure, u.stageId, u.typeId, u.classId, u.systemId, u.systemKind, u.sizeGroup]),
      what: u.groupLabel, reason: u.reason, ...(u.elementCount !== undefined ? { elementCount: u.elementCount } : {}) })),
    ...p.noRate.map((n) => ({ identity: canonicalJson(["no_rate", n.work, n.system, n.code, n.stageId, n.systemId, n.systemKind, n.sizeGroup]),
      what: n.groupLabel, reason: `the price list has no rate for ${n.system} ${n.code}`, elementCount: n.elementCount })),
  ];
  const total: MoneyAmount = { minor: p.total.minor, currency: p.total.currency };
  return {
    state: "priced", from: "price_list", basisKey: p.rateSnapshot ? `price_list:${canonicalJson([p.source.id, p.source.effectiveDate, p.source.currency, p.phaseId, p.rateSnapshot])}` : "", currency: p.source.currency, total,
    coverage: p.coverage.status, byUse: [], unpriced,
    message: p.coverage.status === "complete" ? `Every measured group is priced with ${p.source.id}.` : `${unpriced.length} group${unpriced.length === 1 ? " has" : "s have"} no price in ${p.source.id}: the total leaves ${unpriced.length === 1 ? "it" : "them"} out, never as zero.`,
  };
}

/* ----------------------------------------------------------------- change */

export interface DesignMetricsChange {
  readonly from: { readonly modelId: string; readonly revision: number };
  readonly to: { readonly modelId: string; readonly revision: number };
  /** Withheld, with the reason, when the two weren't read the same way. */
  readonly grossArea: { readonly total: Measure; readonly byUse: readonly { readonly use: string; readonly area: Measure }[]; readonly byLevel: readonly { readonly levelId: string | null; readonly area: Measure }[] } | { readonly withheld: string };
  readonly counts: { readonly total: number; readonly byKind: Readonly<Record<string, number>> } | { readonly withheld: string };
  readonly cost: { readonly amount: MoneyAmount } | { readonly withheld: string };
  readonly carbon: { readonly kgCo2e: number } | { readonly withheld: string };
}

/**
 * What changed from `before` to `after`, after checking they measure the same
 * thing: the same model, the same use key and (for cost / carbon) the same
 * basis. Anything not like for like is withheld with the reason, never subtracted.
 */
export function designMetricsChange(
  before: DesignMetrics & { readonly cost?: DesignMetricsCost; readonly carbon?: DesignMetricsCarbon },
  after: DesignMetrics & { readonly cost?: DesignMetricsCost; readonly carbon?: DesignMetricsCarbon },
): DesignMetricsChange {
  const sameModel = before.basis.modelId === after.basis.modelId;
  const notModel = `These are two models (${before.basis.modelId} and ${after.basis.modelId}), not two states of one.`;
  const area2 = (v: number): Measure => measure("area", v, "m2");
  let grossArea: DesignMetricsChange["grossArea"];
  if (!sameModel) grossArea = { withheld: notModel };
  else if (before.occupancyKey !== after.occupancyKey) grossArea = { withheld: `Uses were read from ${before.occupancyKey} before and ${after.occupancyKey} after.` };
  else {
    const uses = new Set([...before.grossArea.byUse.map((u) => u.use), ...after.grossArea.byUse.map((u) => u.use)]);
    const useArea = (m: DesignMetrics, use: string): number => m.grossArea.byUse.find((u) => u.use === use)?.area.value ?? 0;
    const lv = new Set([...before.grossArea.byLevel.map((l) => l.levelId ?? ""), ...after.grossArea.byLevel.map((l) => l.levelId ?? "")]);
    const levelArea = (m: DesignMetrics, id: string): number => m.grossArea.byLevel.find((l) => (l.levelId ?? "") === id)?.area.value ?? 0;
    grossArea = {
      total: area2(after.grossArea.total.value - before.grossArea.total.value),
      byUse: [...uses].sort(cmp).map((use) => ({ use, area: area2(useArea(after, use) - useArea(before, use)) })).filter((u) => u.area.value !== 0),
      byLevel: [...lv].sort(cmp).map((id) => ({ levelId: id === "" ? null : id, area: area2(levelArea(after, id) - levelArea(before, id)) })).filter((l) => l.area.value !== 0),
    };
  }
  let counts: DesignMetricsChange["counts"];
  if (!sameModel) counts = { withheld: notModel };
  else {
    const kinds = new Set([...Object.keys(before.counts.byKind), ...Object.keys(after.counts.byKind)]);
    const byKind: Record<string, number> = {};
    for (const k of [...kinds].sort(cmp)) {
      const d = (after.counts.byKind[k] ?? 0) - (before.counts.byKind[k] ?? 0);
      if (d !== 0) byKind[k] = d;
    }
    counts = { total: after.counts.total - before.counts.total, byKind };
  }
  let cost: DesignMetricsChange["cost"];
  const b = before.cost;
  const a = after.cost;
  if (!sameModel) cost = { withheld: notModel };
  else if (!b || !a || b.state !== "priced" || a.state !== "priced") cost = { withheld: "A cost needs a cost basis bound on both sides." };
  else if (b.from === "rates" && a.from === "rates" && before.occupancyKey !== after.occupancyKey) cost = { withheld: `Uses were read from ${before.occupancyKey} before and ${after.occupancyKey} after.` };
  else if (!b.basisKey || !a.basisKey) cost = { withheld: "The price list's rate snapshot is missing, so the rates cannot be compared." };
  else if (b.currency !== a.currency || b.basisKey !== a.basisKey) cost = { withheld: "The two were priced on different bases (rates or price list changed), so their difference isn't a change in the design." };
  else if (b.coverage !== a.coverage || JSON.stringify(b.unpriced.map((u) => u.identity ?? u.what).sort(cmp)) !== JSON.stringify(a.unpriced.map((u) => u.identity ?? u.what).sort(cmp))) {
    cost = { withheld: "What has no price differs between the two, so the totals don't cover the same work." };
  } else cost = { amount: { minor: a.total.minor - b.total.minor, currency: a.currency } };
  const carbon = designMetricsCarbonChange(before.carbon, after.carbon, sameModel, notModel);
  return { from: before.basis, to: after.basis, grossArea, counts, cost, carbon };
}
