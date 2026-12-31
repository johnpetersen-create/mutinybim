// SPDX-License-Identifier: Apache-2.0
import {
  MAX_ELEMENT_IDS_PER_EDIT, MAX_SITE_ZONE_PERIODS, SAFETY_ZONE_KIND_KEY, SAFETY_ZONE_KINDS, SAFETY_ZONE_POLICIES, SAFETY_ZONE_RULES_KEY, SAFETY_ZONE_TRIGGER_KEY, SAFETY_ZONE_TRIGGERS,
  SITE_ZONE_FROM_KEY, SITE_ZONE_KEY, SITE_ZONE_KINDS, SITE_ZONE_STAGE_KEY, SITE_ZONE_TO_KEY,
  circleOutline, elementsOfKind, formatSafetyZoneRules, isPlannedDate, isReadonlyArray, isSafetyZoneKind, isSafetyZonePolicy, isSafetyZoneTrigger, isSiteZoneKind,
  layoutCoordinateText, lengthText, readSiteZones, siteZoneCentre, siteZoneLine, siteZoneMarkOf, siteZoneSeries,
  siteZoneStageWindow, siteZoneWindowProblems, sortSiteZones, unitSystemOf, type Command, type ModelState, type SafetyZoneKind, type SafetyZoneRule, type SafetyZoneTrigger, type SiteZoneFeature, type SiteZoneKind, type SiteZoneStage,
} from "@permitzip/bim-kernel";
import { describeLayoutBasis, layoutBasisOf, layoutPointToSite } from "@permitzip/bim-kernel/formats";
import type { FallHazardEdge } from "@permitzip/bim-pack-architecture";
type FallHazardTiming = FallHazardEdge["timing"];
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { readFallHazards } from "./kit-fall-hazards";
import { lengthOptionIn } from "./length-option";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { scriptSiteZoneCopy, type ScriptSiteZone } from "./output";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf, withWorkingEdits } from "./working";

/**
 * Site safety zones for a worker or equipment tracking system: restricted
 * areas, hazards, muster points and level boundaries read from the model
 * (`civil.safetyZones`), optional unguarded fall-hazard edges exported as
 * linear `kind: "hazard"` features (`LineString` in GeoJSON), marked with
 * `civil.markSafetyZone`, and written as GeoJSON with
 * `documents.exportModel(ctx, { format: "site-zones-geojson", zones })`.
 */

/** Explicit thresholds and options for including unguarded fall-hazard edges as linear hazard zones (`LineString` in GeoJSON). */
export interface SafetyZoneFallHazardsSpec {
  /** Lowest guard top that counts, above the walking surface (`units.in(42)`). Required: no height is bundled. */
  readonly guardHeight: Measure;
  /** Report an edge only where the surface below is further down than this (`units.in(30)`). Required: no drop is bundled. */
  readonly minDrop: Measure;
  /** Only these slabs and roofs (ids). */
  readonly ids?: readonly string[];
  /** How far out from the edge the drop is measured. Default 1 m. */
  readonly reach?: Measure;
  /** How far either side of the edge a guard may stand. Default 300 mm. */
  readonly band?: Measure;
  /** Largest vertical gap below or between pieces that still reads as one guard. Default 150 mm. */
  readonly maxGap?: Measure;
  /** Most fall-hazard edge runs to include (default 200, at most 1000). */
  readonly maxItems?: number;
  /** Read construction stages (default true) so edges guarded only by a later stage are tagged construction-only and carry the stage dates when planned. */
  readonly stages?: boolean;
  /** Which edge timings to include (`"permanent"`, `"construction_only"`). Omitted: all unguarded runs found. */
  readonly timing?: readonly FallHazardTiming[];
}

export interface SafetyZonesSpec {
  /** Which kinds to read. Omitted: all four. */
  readonly include?: readonly SiteZoneKind[];
  /** Level ids or names. Omitted: every level. */
  readonly levels?: readonly string[];
  /** Include unguarded slab and roof edges from the fall-hazard review as linear `kind: "hazard"` zones (`LineString` in GeoJSON). Needs `reads: { all: true }`. */
  readonly fallHazards?: SafetyZoneFallHazardsSpec;
}
const SAFETY_ZONE_FALL_HAZARDS_OPTIONS = knownOptionKeys<SafetyZoneFallHazardsSpec>({
  guardHeight: true, minDrop: true, ids: true, reach: true, band: true, maxGap: true, maxItems: true, stages: true, timing: true,
});
const FALL_HAZARD_TIMINGS: readonly FallHazardTiming[] = ["permanent", "construction_only"];
const SAFETY_ZONES_OPTIONS = knownOptionKeys<SafetyZonesSpec>({ include: true, levels: true, fallHazards: true });

/** One zone: the fields its file carries, and where it is on the site in the saved CRS unit (null without a survey basis). */
export interface SafetyZone extends ScriptSiteZone {
  readonly site: {
    /** A point inside the largest outline, matching the one printed in the schedule. */
    readonly centre: { readonly easting: number; readonly northing: number };
    readonly bottom: number;
    readonly top: number | null;
  } | null;
}

export interface SafetyZoneSet {
  readonly items: readonly SafetyZone[];
  /** The saved survey basis in words, or null when there is none (`basisProblem` says what to set). */
  readonly basis: string | null;
  readonly unit: "m" | "ft" | "ftUS" | null;
  readonly basisProblem?: string;
  /** Marked elements that could not be read, each with the reason. */
  readonly skipped: readonly string[];
}

const r4 = (v: number) => Number(layoutCoordinateText(v));
const READ_KINDS = ["level", "zone", "space", "slab", "room", "site"] as const;

export function safetyZones(ctx: ScriptContext, spec: SafetyZonesSpec = {}): SafetyZoneSet {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("civil.safetyZones takes { include?, levels?, fallHazards? }.");
  assertKnownOptions(spec, SAFETY_ZONES_OPTIONS, "civil.safetyZones");
  return readZoneSet(ctx, spec, "civil.safetyZones", false, (set) => set);
}

const STAGE_READ = "construction_stage";

function validateFallHazardsSpec(raw: SafetyZoneFallHazardsSpec, fn: string): readonly FallHazardTiming[] | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScriptRunError(`${fn} fallHazards takes { guardHeight, minDrop, ids?, reach?, band?, maxGap?, maxItems?, stages?, timing? }.`);
  }
  assertKnownOptions(raw, SAFETY_ZONE_FALL_HAZARDS_OPTIONS, `${fn} fallHazards`);
  if (raw.guardHeight === undefined) throw new ScriptRunError(`${fn} fallHazards: supply guardHeight above zero, such as units.in(42). No height is assumed.`);
  if (raw.minDrop === undefined) throw new ScriptRunError(`${fn} fallHazards: supply minDrop, such as units.in(30). No drop is assumed.`);
  if (raw.timing !== undefined) {
    if (!isReadonlyArray(raw.timing) || raw.timing.length === 0) {
      throw new ScriptRunError(`${fn} fallHazards.timing names at least one timing: "permanent", "construction_only". Leave it out for all.`);
    }
    const bad = raw.timing.filter((t) => !FALL_HAZARD_TIMINGS.includes(t));
    if (bad.length) throw new ScriptRunError(`${fn} fallHazards.timing can't include ${bad.map((t) => JSON.stringify(t)).join(", ")}: use "permanent" or "construction_only".`);
    return [...new Set(raw.timing)];
  }
  return undefined;
}

function fallHazardEdgeName(model: ModelState, edge: FallHazardEdge): string {
  const units = unitSystemOf(model);
  const el = model.elements[edge.surfaceId];
  const rawName = el && "name" in el && typeof el.name === "string" ? el.name.trim() : "";
  const surfaceLabel = rawName || edge.surfaceId;
  const guardNote = edge.guard === "low" && edge.guardMm !== undefined ? `low guard ${lengthText(edge.guardMm, units)}` : "no guard";
  const timingNote = edge.timing === "construction_only" ? ", construction only" : "";
  const full = `${edge.tag} fall hazard: ${surfaceLabel} edge ${edge.edge} (${guardNote}, ${lengthText(edge.dropMm, units)} drop${timingNote})`;
  return full.length <= 120 ? full : `${full.slice(0, 117)}...`;
}

function fallHazardEdgeWindow(model: ModelState, edge: FallHazardEdge): { readonly window: { readonly from: string; readonly to: string }; readonly stage: SiteZoneStage } | null {
  if (edge.timing !== "construction_only" || !edge.openWhile) return null;
  const fromWin = siteZoneStageWindow(model.elements, edge.openWhile.from.id);
  const untilWin = siteZoneStageWindow(model.elements, edge.openWhile.until.id);
  if ("problem" in fromWin || "problem" in untilWin) return null;
  const from = fromWin.window.from;
  const to = untilWin.window.to;
  if (!from || !to || siteZoneWindowProblems({ from, to }).length > 0) return null;
  return { window: { from, to }, stage: fromWin.stage };
}

function fallHazardZoneFeatures(
  model: ModelState,
  spec: SafetyZoneFallHazardsSpec,
  levels: readonly string[] | undefined,
  timings: readonly FallHazardTiming[] | undefined,
  usedIds: Set<string>,
): { readonly features: SiteZoneFeature[]; readonly skipped: string[] } {
  const report = readFallHazards(model, {
    guardHeight: spec.guardHeight,
    minDrop: spec.minDrop,
    ...(levels ? { levels } : {}),
    ...(spec.ids ? { ids: spec.ids } : {}),
    ...(spec.reach !== undefined ? { reach: spec.reach } : {}),
    ...(spec.band !== undefined ? { band: spec.band } : {}),
    ...(spec.maxGap !== undefined ? { maxGap: spec.maxGap } : {}),
    ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
    ...(spec.stages !== undefined ? { stages: spec.stages } : {}),
  });
  const allowedTimings = timings ? new Set<FallHazardTiming>(timings) : null;
  const features: SiteZoneFeature[] = [];
  const skipped: string[] = [];
  const uniqueId = (base: string) => {
    const trimmed = base.slice(0, 190);
    let id = trimmed;
    for (let n = 2; usedIds.has(id); n++) id = `${trimmed}~${n}`;
    usedIds.add(id);
    return id;
  };
  for (const edge of report.edges) {
    if (allowedTimings && !allowedTimings.has(edge.timing)) continue;
    const level = edge.levelId ? model.elements[edge.levelId] : undefined;
    if (level?.kind !== "level") {
      skipped.push(`${edge.tag} (${edge.surfaceId}): its level ${edge.levelId ?? "(none)"} was not found. Nothing was exported for it.`);
      continue;
    }
    const line = siteZoneLine([edge.from, edge.to]);
    if (!line) {
      skipped.push(`${edge.tag} (${edge.surfaceId}): its edge segment is shorter than 0.5 mm or non-finite. Nothing was exported for it.`);
      continue;
    }
    const bottomMm = edge.dropMm > 0 ? edge.elevationMm - edge.dropMm : edge.elevationMm;
    const topMm = edge.dropMm > 0 ? edge.elevationMm : null;
    const stageWindow = fallHazardEdgeWindow(model, edge);
    features.push({
      id: uniqueId(`fall-hazard:${edge.surfaceId}:${edge.tag.toLowerCase()}`),
      name: fallHazardEdgeName(model, edge),
      kind: "hazard",
      levelId: level.id,
      levelName: level.name,
      polygons: [],
      lines: [line],
      bottomMm,
      topMm,
      ...(stageWindow ? { window: stageWindow.window, stage: stageWindow.stage } : {}),
      sourceIds: [edge.surfaceId],
    });
  }
  if (report.truncated) {
    const omitted = report.summary.runs - report.edges.length;
    if (omitted > 0) skipped.push(`Fall-hazard edges: ${omitted} more unguarded runs were cut by maxItems (${report.edges.length}).`);
  }
  return { features, skipped };
}

function readZoneSet<T>(ctx: ScriptContext, spec: SafetyZonesSpec, fn: string, needStages: boolean, then: (set: SafetyZoneSet, model: ModelState, features: readonly SiteZoneFeature[]) => T): T {
  let kinds: SiteZoneKind[] | undefined;
  if (spec.include !== undefined) {
    if (!isReadonlyArray(spec.include) || spec.include.length === 0) throw new ScriptRunError(`${fn} include names at least one kind: ${SITE_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}. Leave it out for all of them.`);
    const bad = spec.include.filter((k) => !isSiteZoneKind(k));
    if (bad.length) throw new ScriptRunError(`${fn} can't include ${bad.map((k) => JSON.stringify(k)).join(", ")}: use ${SITE_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}.`);
    kinds = [...new Set(spec.include)];
  }
  if (spec.levels !== undefined && (!isReadonlyArray(spec.levels) || spec.levels.length === 0 || spec.levels.some((l) => typeof l !== "string" || !l.trim()))) {
    throw new ScriptRunError(`${fn} levels names at least one level by id or name. Leave it out for every level.`);
  }
  let fallTimings: readonly FallHazardTiming[] | undefined;
  if (spec.fallHazards !== undefined) {
    fallTimings = validateFallHazardsSpec(spec.fallHazards, fn);
    if (kinds && !kinds.includes("hazard")) {
      throw new ScriptRunError(`${fn}: fallHazards produces "hazard" zones, which include leaves out. Add "hazard" to include or leave include out.`);
    }
  }
  const slice = sliceOf(ctx);
  const stagesUnread = slice !== undefined && !sliceHoldsAll(slice, STAGE_READ);
  if (slice) {
    if (spec.fallHazards !== undefined && !slice.complete && !slice.reads.all) {
      throw new ScriptReadError(`${fn} with fallHazards scans slabs, roofs and surrounding guards across the whole model and needs reads: { all: true }.`);
    }
    const unread = [...READ_KINDS, ...(needStages ? [STAGE_READ] : [])].filter((k) => !sliceHoldsAll(slice, k));
    if (unread.length) {
      throw new ScriptReadError(slice.areaOnly
        ? `${fn} needs every marked zone in the model, and only one area was read. Run the script again without a level or zone filter.`
        : `${fn} reads every marked zone, space and slab${needStages ? " and every construction stage" : ""}, and this script's reads don't bring all of ${unread.join(", ")}. Add reads: { levels: true, kinds: ["site", "zone", "space", "slab", "room"${needStages ? `, "${STAGE_READ}"` : ""}] }.`);
    }
  }
  return onWorking(ctx, fn, (model): T => {
    let levelIds: string[] | undefined;
    if (spec.levels) {
      const levels = elementsOfKind(model.elements, "level");
      levelIds = spec.levels.map((want) => {
        const w = want.trim();
        const hit = levels.find((l) => l.id === w) ?? levels.find((l) => l.name.toLowerCase() === w.toLowerCase());
        if (!hit) throw new ScriptRunError(`${fn}: level "${want}" was not found.`);
        return hit.id;
      });
    }
    if (stagesUnread) {
      // A zone that follows a stage can't be read without the stage: say so rather than call the stage gone.
      const following = ["zone", "space", "slab"].flatMap((k) => elementsOfKind(model.elements, k as "zone")).filter((el) => {
        const values = Reflect.get(el, "values") as Readonly<Record<string, unknown>> | undefined;
        return values?.[SITE_ZONE_STAGE_KEY] !== undefined;
      }).map((el) => el.id).sort();
      if (following.length) throw new ScriptReadError(`${fn}: ${following.slice(0, 5).join(", ")}${following.length > 5 ? ` and ${following.length - 5} more` : ""} follow a construction stage's dates, and this script's reads don't bring construction stages. Add "${STAGE_READ}" to reads.kinds.`);
    }
    const read = readSiteZones(model, { ...(kinds ? { kinds } : {}), ...(levelIds ? { levelIds } : {}) });
    let allFeatures: readonly SiteZoneFeature[] = read.features;
    const allSkipped = [...read.skipped];
    if (spec.fallHazards !== undefined) {
      const usedIds = new Set(read.features.map((f) => f.id));
      const fh = fallHazardZoneFeatures(model, spec.fallHazards, spec.levels, fallTimings, usedIds);
      allFeatures = sortSiteZones([...read.features, ...fh.features]);
      allSkipped.push(...fh.skipped);
    }
    const found = layoutBasisOf(model);
    const basis = "basis" in found ? found.basis : null;
    const set: SafetyZoneSet = {
      items: allFeatures.map((f): SafetyZone => {
        const zone = scriptSiteZoneCopy(f);
        if (!basis) return { ...zone, site: null };
        const c = layoutPointToSite(basis, { ...siteZoneCentre(f), z: 0 });
        const elev = (mm: number) => r4(layoutPointToSite(basis, { x: 0, y: 0, z: mm }).elevation);
        return { ...zone, site: { centre: { easting: r4(c.easting), northing: r4(c.northing) }, bottom: elev(f.bottomMm), top: f.topMm === null ? null : elev(f.topMm) } };
      }),
      basis: basis ? describeLayoutBasis(basis) : null,
      unit: basis?.linearUnit ?? null,
      ...("problem" in found ? { basisProblem: found.problem } : {}),
      skipped: allSkipped,
    };
    return then(set, model, allFeatures);
  });
}

export interface SafetyZoneSeriesSpec extends SafetyZonesSpec {
  /** First day to cover, YYYY-MM-DD. Omitted: from the start, with an opening period before anything planned starts or stops. */
  readonly from?: string;
  /** Last day to cover, YYYY-MM-DD. Omitted: the last period runs on. */
  readonly to?: string;
}
const SERIES_OPTIONS = knownOptionKeys<SafetyZoneSeriesSpec>({ include: true, levels: true, fallHazards: true, from: true, to: true });

/** One period of a zone series: the zones in force on every day of it. Give it to documents.exportModel as `zones` for that period's file. */
export interface SafetyZonePeriod {
  /** First day, YYYY-MM-DD; null for the opening period. */
  readonly from: string | null;
  /** Last day, YYYY-MM-DD; null for the last period, which runs on. */
  readonly until: string | null;
  /** Construction stages planned on site on every day of the period. */
  readonly stages: readonly SiteZoneStage[];
  readonly items: readonly SafetyZone[];
}

export interface SafetyZoneSeries {
  readonly periods: readonly SafetyZonePeriod[];
  /** Every zone read, in force or not, as civil.safetyZones returns them. */
  readonly zones: SafetyZoneSet;
}

/**
 * The site safety zones in force period by period, as the 4D schedule plans
 * them: a period starts each day a zone's window opens or the day after it
 * closes, and each day a construction stage is planned to start or the day
 * after it is planned to finish. A zone that follows a stage
 * (`civil.markSafetyZone(ctx, { stage })`) takes that stage's planned dates.
 */
export function safetyZoneSeries(ctx: ScriptContext, spec: SafetyZoneSeriesSpec = {}): SafetyZoneSeries {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("civil.safetyZoneSeries takes { include?, levels?, fallHazards?, from?, to? }.");
  assertKnownOptions(spec, SERIES_OPTIONS, "civil.safetyZoneSeries");
  for (const [k, v] of [["from", spec.from], ["to", spec.to]] as const) {
    if (v !== undefined && (typeof v !== "string" || !isPlannedDate(v))) throw new ScriptRunError(`civil.safetyZoneSeries ${k} is a date written YYYY-MM-DD, not ${JSON.stringify(v)}.`);
  }
  if (spec.from !== undefined && spec.to !== undefined && spec.to < spec.from) throw new ScriptRunError(`civil.safetyZoneSeries ends (${spec.to}) before it starts (${spec.from}).`);
  const { include, levels, fallHazards } = spec;
  return readZoneSet(ctx, { ...(include !== undefined ? { include } : {}), ...(levels !== undefined ? { levels } : {}), ...(fallHazards !== undefined ? { fallHazards } : {}) }, "civil.safetyZoneSeries", true, (set, model, features) => {
    const periods = siteZoneSeries(model, features, { ...(spec.from ? { from: spec.from } : {}), ...(spec.to ? { to: spec.to } : {}) });
    if (periods.length > MAX_SITE_ZONE_PERIODS) throw new ScriptRunError(`civil.safetyZoneSeries found ${periods.length} periods, more than ${MAX_SITE_ZONE_PERIODS}. Give from and to for a shorter stretch.`);
    const byId = new Map(set.items.map((z) => [z.id, z]));
    return {
      periods: periods.map((p) => ({ from: p.from, until: p.until, stages: p.stages.map((st) => ({ ...st })), items: p.featureIds.flatMap((id) => byId.get(id) ?? []) })),
      zones: set,
    };
  });
}

/** The zones of a zone set as an export request carries them. */
export function safetyZonesForExport(zones: SafetyZoneSet | SafetyZonePeriod | readonly ScriptSiteZone[]): ScriptSiteZone[] {
  const rows = isReadonlyArray(zones) ? zones : zones?.items;
  if (!isReadonlyArray(rows) || rows.length === 0) throw new ScriptRunError("documents.exportModel zones: give the result of civil.safetyZones or a period of civil.safetyZoneSeries (with at least one zone), or its items.");
  return rows.map((z, i) => {
    if (!z || typeof z !== "object" || !isReadonlyArray(z.polygons) || (z.lines !== undefined && !isReadonlyArray(z.lines)) || !isReadonlyArray(z.sourceIds)) {
      throw new ScriptRunError(`documents.exportModel zones: zone ${i + 1} isn't one civil.safetyZones returned.`);
    }
    return scriptSiteZoneCopy(z);
  });
}

export interface MarkSafetyZoneSpec {
  /** Zones, spaces or slabs to mark. */
  readonly ids: readonly string[];
  readonly kind: SiteZoneKind;
  /** Optional time window: ISO 8601 dates or date-times. */
  readonly from?: string;
  readonly to?: string;
  /** Optional construction stage id, instead of from and to: the zone is in force while the stage is planned on site, and follows its dates. */
  readonly stage?: string;
  /** Replace a different kind or window already stored. Default false: that is refused. */
  readonly replace?: boolean;
}
const MARK_OPTIONS = knownOptionKeys<MarkSafetyZoneSpec>({ ids: true, kind: true, from: true, to: true, stage: true, replace: true });

/**
 * Marks zones, spaces or slabs as site safety zones (`site_safety.zone`, and the
 * window as `site_safety.from` / `site_safety.to`). A different kind or window
 * already stored is refused unless `replace: true`; a window left out keeps the
 * one stored.
 */
export function markSafetyZone(ctx: ScriptContext, spec: MarkSafetyZoneSpec): readonly string[] {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError('civil.markSafetyZone takes { ids, kind, from?, to?, stage?, replace? }.');
  assertKnownOptions(spec, MARK_OPTIONS, "civil.markSafetyZone");
  if (!isReadonlyArray(spec.ids) || spec.ids.length === 0 || spec.ids.some((id) => typeof id !== "string" || !id.trim())) throw new ScriptRunError("civil.markSafetyZone needs ids: the zones, spaces or slabs to mark.");
  if (new Set(spec.ids).size !== spec.ids.length) throw new ScriptRunError("civil.markSafetyZone lists an id twice.");
  if (!isSiteZoneKind(spec.kind)) throw new ScriptRunError(`civil.markSafetyZone kind is one of ${SITE_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}.`);
  if (spec.replace !== undefined && typeof spec.replace !== "boolean") throw new ScriptRunError("civil.markSafetyZone replace is true or false.");
  const windowProblems = siteZoneWindowProblems({ from: spec.from, to: spec.to });
  if (windowProblems.length) throw new ScriptRunError(`civil.markSafetyZone: ${windowProblems.join("; ")}.`);
  if (spec.stage !== undefined && (typeof spec.stage !== "string" || !spec.stage.trim())) throw new ScriptRunError("civil.markSafetyZone stage is a construction stage id (schedule.stages lists them).");
  if (spec.stage !== undefined && (spec.from !== undefined || spec.to !== undefined)) throw new ScriptRunError("civil.markSafetyZone takes a stage or its own from and to, not both: a zone that follows a stage takes the stage's planned dates.");
  const replace = spec.replace === true;
  if (spec.stage !== undefined) {
    const found = onWorking(ctx, "civil.markSafetyZone", (model) => siteZoneStageWindow(model.elements, spec.stage));
    if ("problem" in found) {
      const gone = !onWorking(ctx, "civil.markSafetyZone", (model) => model.elements[spec.stage as string]);
      throw new ScriptRunError(`civil.markSafetyZone: ${gone ? `construction stage ${spec.stage} was not found. Add "construction_stage" to reads.kinds; schedule.stages lists the stages` : found.problem.replace(/^its /, "the ")}.`);
    }
  }
  const ids = onWorking(ctx, "civil.markSafetyZone", (model) => spec.ids.map((id) => {
    const el = model.elements[id];
    if (!el) throw new ScriptRunError(`civil.markSafetyZone: ${id} was not found. Add its kind to reads.kinds.`);
    if (el.kind !== "zone" && el.kind !== "space" && el.kind !== "slab") throw new ScriptRunError(`civil.markSafetyZone: ${id} is a ${el.kind}; mark a zone, a space or a slab.`);
    if (el.kind === "slab" && spec.kind !== "level_boundary") throw new ScriptRunError(`civil.markSafetyZone: ${id} is a slab, which can only mark a level boundary.`);
    const values = (Reflect.get(el, "values") ?? {}) as Readonly<Record<string, unknown>>;
    const had = siteZoneMarkOf(el);
    if (had !== undefined && had !== spec.kind && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} is already marked ${JSON.stringify(had)}. Pass replace: true to make it ${spec.kind}.`);
    const storedStage = values[SITE_ZONE_STAGE_KEY];
    if (spec.stage !== undefined) {
      if (storedStage !== undefined && storedStage !== spec.stage && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} already follows stage ${JSON.stringify(storedStage)}. Pass replace: true to change it.`);
      if ((values[SITE_ZONE_FROM_KEY] !== undefined || values[SITE_ZONE_TO_KEY] !== undefined) && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} already has its own window. Pass replace: true to have it follow the stage instead.`);
      return id;
    }
    if (storedStage !== undefined && (spec.from !== undefined || spec.to !== undefined) && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} follows stage ${JSON.stringify(storedStage)}. Pass replace: true to give it its own window instead.`);
    const keepStored = storedStage === undefined;
    const from = spec.from ?? (keepStored ? values[SITE_ZONE_FROM_KEY] : undefined);
    const to = spec.to ?? (keepStored ? values[SITE_ZONE_TO_KEY] : undefined);
    for (const [key, given] of [[SITE_ZONE_FROM_KEY, spec.from], [SITE_ZONE_TO_KEY, spec.to]] as const) {
      const stored = values[key];
      if (given !== undefined && stored !== undefined && stored !== given && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} already has ${key} ${JSON.stringify(stored)}. Pass replace: true to change it.`);
    }
    const merged = siteZoneWindowProblems({ from, to });
    if (merged.length) throw new ScriptRunError(`civil.markSafetyZone: with what ${id} already stores, ${merged.join("; ")}.`);
    return id;
  }));
  // A zone follows a stage or has its own window, never both: switching clears the other.
  const values = spec.stage !== undefined
    ? { [SITE_ZONE_KEY]: spec.kind, [SITE_ZONE_STAGE_KEY]: spec.stage, ...(replace ? { [SITE_ZONE_FROM_KEY]: null, [SITE_ZONE_TO_KEY]: null } : {}) }
    : { [SITE_ZONE_KEY]: spec.kind, ...(spec.from !== undefined ? { [SITE_ZONE_FROM_KEY]: spec.from } : {}), ...(spec.to !== undefined ? { [SITE_ZONE_TO_KEY]: spec.to } : {}), ...(replace && (spec.from !== undefined || spec.to !== undefined) ? { [SITE_ZONE_STAGE_KEY]: null } : {}) };
  withWorkingEdits(ctx, "civil.markSafetyZone", () => {
    for (let i = 0; i < ids.length; i += MAX_ELEMENT_IDS_PER_EDIT) {
      ctx.edit({ type: "set_element_values", elementIds: ids.slice(i, i + MAX_ELEMENT_IDS_PER_EDIT), values });
    }
  });
  return ids;
}

/** Circular safety zone footprint (e.g. an excavator tail-swing circle). */
export interface SafetyZoneCircleSpec {
  readonly center: { readonly x: Measure | number; readonly y: Measure | number };
  readonly radius: Measure;
  readonly segments?: number;
}

/** Create an operational site-safety zone with kind, time window or 4D stage, audience rules, and optional trigger. */
export interface CreateSafetyZoneSpec {
  readonly id?: string;
  readonly name: string;
  readonly kind: SafetyZoneKind;
  /** Level id or name (default "Level 1"). */
  readonly level?: string;
  /** Polygon outline in model coordinates (Measure or mm). Mutually exclusive with `circle`. */
  readonly outline?: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
  /** Circular footprint (e.g. excavator tail-swing radius). Mutually exclusive with `outline`. */
  readonly circle?: SafetyZoneCircleSpec;
  /** Bottom offset above the level's floor (default 0). */
  readonly bottom?: Measure;
  /** Top height above the level's floor (default 3 m). */
  readonly top?: Measure;
  /** Active time window start (ISO 8601 date or date-time). Mutually exclusive with `stage`. */
  readonly from?: string;
  /** Active time window end (ISO 8601 date or date-time). Mutually exclusive with `stage`. */
  readonly to?: string;
  /** Linked 4D construction stage id whose planned dates open and close the zone. */
  readonly stage?: string;
  /** Audience rules: who the zone excludes, warns, or permits (machines, people, or a named role such as signaller). */
  readonly rules: readonly SafetyZoneRule[];
  /** Optional activation trigger: "always" (default), "moving", "slewing", or "reversing". */
  readonly trigger?: SafetyZoneTrigger;
  /** Optional GeoJSON tracker kind ("restricted" | "hazard" | "muster") to also include in site-zones-geojson export. */
  readonly trackerKind?: Exclude<SiteZoneKind, "level_boundary">;
}

export interface CreatedSafetyZone {
  readonly id: string;
  readonly name: string;
  readonly kind: SafetyZoneKind;
  readonly levelId: string;
  readonly bottomMm: number;
  readonly topMm: number;
  readonly rules: readonly SafetyZoneRule[];
  readonly trigger: SafetyZoneTrigger;
  readonly window?: { readonly from?: string; readonly to?: string };
  readonly stage?: SiteZoneStage;
}

const CREATE_SAFETY_ZONE_OPTIONS = knownOptionKeys<CreateSafetyZoneSpec>({
  id: true, name: true, kind: true, level: true, outline: true, circle: true, bottom: true, top: true,
  from: true, to: true, stage: true, rules: true, trigger: true, trackerKind: true,
});
const CIRCLE_OPTIONS = knownOptionKeys<SafetyZoneCircleSpec>({ center: true, radius: true, segments: true });
const POINT_OPTIONS = knownOptionKeys<{ readonly x: Measure | number; readonly y: Measure | number }>({ x: true, y: true });
const RULE_OPTIONS = knownOptionKeys<SafetyZoneRule>({ subject: true, policy: true });

function coordMm(v: Measure | number, what: string): number {
  return Math.round(lengthOptionIn(v, "mm", what) * 1000) / 1000;
}

function safetyZoneSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `safety-zone-${slug || "item"}`;
}

/**
 * Create an operational site-safety zone (`gen.zone`) carrying a kind
 * (`exclusion`, `pedestrian_route`, `swing_sector`, `fall_zone`, `reversing_path`),
 * an active time window or linked 4D construction stage, audience rules
 * (`machines`, `people`, or a named role such as `signaller` as `exclude`,
 * `warn`, or `permit`), and an optional motion trigger (`always`, `moving`,
 * `slewing`, `reversing`). Checked against moves by `checks.safetyZones` and
 * exported to IFC 4.3 as `IfcSpatialZone` + `Pset_Risk` + `IfcTask`/`IfcTaskTime`.
 */
export function createSafetyZone(ctx: ScriptContext, spec: CreateSafetyZoneSpec): CreatedSafetyZone {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("civil.createSafetyZone takes { name, kind, outline | circle, rules, from?, to?, stage?, trigger?, level?, bottom?, top?, id?, trackerKind? }.");
  assertKnownOptions(spec, CREATE_SAFETY_ZONE_OPTIONS, "civil.createSafetyZone");
  if (typeof spec.name !== "string" || !spec.name.trim()) throw new ScriptRunError("civil.createSafetyZone needs a non-empty name.");
  if (!isSafetyZoneKind(spec.kind)) throw new ScriptRunError(`civil.createSafetyZone kind must be one of ${SAFETY_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}.`);
  const hasOutline = spec.outline !== undefined;
  const hasCircle = spec.circle !== undefined;
  if (hasOutline === hasCircle) throw new ScriptRunError("civil.createSafetyZone needs either outline or circle, not both.");

  let pts: readonly { readonly x: number; readonly y: number }[];
  if (spec.circle !== undefined) {
    if (!spec.circle || typeof spec.circle !== "object") throw new ScriptRunError("civil.createSafetyZone circle must be { center: { x, y }, radius, segments? }.");
    assertKnownOptions(spec.circle, CIRCLE_OPTIONS, "civil.createSafetyZone circle");
    if (!spec.circle.center || typeof spec.circle.center !== "object") throw new ScriptRunError("civil.createSafetyZone circle.center must be { x, y }.");
    assertKnownOptions(spec.circle.center, POINT_OPTIONS, "civil.createSafetyZone circle.center");
    const cx = coordMm(spec.circle.center.x, "circle.center.x");
    const cy = coordMm(spec.circle.center.y, "circle.center.y");
    const radiusMm = coordMm(spec.circle.radius, "circle.radius");
    if (!(radiusMm > 0)) throw new ScriptRunError("civil.createSafetyZone circle.radius must be positive.");
    try {
      pts = circleOutline({ x: cx, y: cy }, radiusMm, spec.circle.segments);
    } catch (err) {
      throw new ScriptRunError(`civil.createSafetyZone circle: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    if (!isReadonlyArray(spec.outline) || spec.outline.length < 3) throw new ScriptRunError("civil.createSafetyZone outline needs at least 3 points.");
    pts = spec.outline.map((p, i) => {
      if (!p || typeof p !== "object") throw new ScriptRunError(`civil.createSafetyZone outline[${i}] must be { x, y }.`);
      assertKnownOptions(p, POINT_OPTIONS, `civil.createSafetyZone outline[${i}]`);
      return { x: coordMm(p.x, `outline[${i}].x`), y: coordMm(p.y, `outline[${i}].y`) };
    });
  }

  if (!isReadonlyArray(spec.rules) || spec.rules.length === 0) {
    throw new ScriptRunError('civil.createSafetyZone needs at least one rule in rules, e.g. [{ subject: "people", policy: "exclude" }].');
  }
  for (const [i, r] of spec.rules.entries()) {
    if (!r || typeof r !== "object") throw new ScriptRunError(`civil.createSafetyZone rules[${i}] must be { subject, policy }.`);
    assertKnownOptions(r, RULE_OPTIONS, `civil.createSafetyZone rules[${i}]`);
    if (!isSafetyZonePolicy(r.policy)) throw new ScriptRunError(`civil.createSafetyZone rules[${i}].policy must be one of ${SAFETY_ZONE_POLICIES.join(", ")}.`);
  }
  let encodedRules: string;
  try {
    encodedRules = formatSafetyZoneRules(spec.rules);
  } catch (err) {
    throw new ScriptRunError(`civil.createSafetyZone: ${err instanceof Error ? err.message : String(err)}`);
  }

  const trigger: SafetyZoneTrigger = spec.trigger ?? "always";
  if (!isSafetyZoneTrigger(trigger)) throw new ScriptRunError(`civil.createSafetyZone trigger must be one of ${SAFETY_ZONE_TRIGGERS.join(", ")}.`);

  if (spec.trackerKind !== undefined && ((spec.trackerKind as string) === "level_boundary" || !isSiteZoneKind(spec.trackerKind))) {
    throw new ScriptRunError('civil.createSafetyZone trackerKind must be "restricted", "hazard", or "muster".');
  }

  const windowProblems = siteZoneWindowProblems({ from: spec.from, to: spec.to });
  if (windowProblems.length) throw new ScriptRunError(`civil.createSafetyZone: ${windowProblems.join("; ")}.`);
  if (spec.stage !== undefined && (typeof spec.stage !== "string" || !spec.stage.trim())) {
    throw new ScriptRunError("civil.createSafetyZone stage must be a non-empty construction stage id.");
  }
  if (spec.stage !== undefined && (spec.from !== undefined || spec.to !== undefined)) {
    throw new ScriptRunError("civil.createSafetyZone takes either stage or from/to, not both.");
  }

  const bottomMm = spec.bottom !== undefined ? coordMm(spec.bottom, "bottom") : 0;
  const topMm = spec.top !== undefined ? coordMm(spec.top, "top") : bottomMm + 3000;
  if (!(topMm > bottomMm)) throw new ScriptRunError("civil.createSafetyZone top must be above bottom.");

  let resolvedStage: SiteZoneStage | undefined;
  let resolvedWindow: { readonly from?: string; readonly to?: string } | undefined;
  if (spec.stage !== undefined) {
    const found = onWorking(ctx, "civil.createSafetyZone", (model) => siteZoneStageWindow(model.elements, spec.stage));
    if ("problem" in found) throw new ScriptRunError(`civil.createSafetyZone: ${found.problem}.`);
    resolvedStage = found.stage;
    resolvedWindow = found.window;
  } else if (spec.from !== undefined || spec.to !== undefined) {
    resolvedWindow = { ...(spec.from !== undefined ? { from: spec.from } : {}), ...(spec.to !== undefined ? { to: spec.to } : {}) };
  }

  const levelId = levelOf(ctx, spec.level ?? "Level 1");
  const id = spec.id?.trim() || safetyZoneSlug(spec.name);
  const values: Record<string, string> = {
    [SAFETY_ZONE_KIND_KEY]: spec.kind,
    [SAFETY_ZONE_RULES_KEY]: encodedRules,
    [SAFETY_ZONE_TRIGGER_KEY]: trigger,
    ...(spec.trackerKind !== undefined ? { [SITE_ZONE_KEY]: spec.trackerKind } : {}),
    ...(spec.stage !== undefined ? { [SITE_ZONE_STAGE_KEY]: spec.stage } : {}),
    ...(spec.from !== undefined ? { [SITE_ZONE_FROM_KEY]: spec.from } : {}),
    ...(spec.to !== undefined ? { [SITE_ZONE_TO_KEY]: spec.to } : {}),
  };

  withWorkingEdits(ctx, "civil.createSafetyZone", () => {
    ctx.edit({
      type: "create_zone",
      zoneId: id,
      name: spec.name.trim(),
      purpose: "firm:site_safety",
      outline: { levelId, outline: pts.map((p) => ({ x: p.x, y: p.y })), bottomMm, topMm },
    } as Command);
    ctx.edit({ type: "set_element_values", elementIds: [id], values });
  });

  return {
    id,
    name: spec.name.trim(),
    kind: spec.kind,
    levelId,
    bottomMm,
    topMm,
    rules: spec.rules.map((r) => ({ subject: r.subject, policy: r.policy })),
    trigger,
    ...(resolvedWindow ? { window: resolvedWindow } : {}),
    ...(resolvedStage ? { stage: resolvedStage } : {}),
  };
}
