// SPDX-License-Identifier: Apache-2.0
import {
  MAX_ELEMENT_IDS_PER_EDIT, MAX_SITE_ZONE_PERIODS, SITE_ZONE_FROM_KEY, SITE_ZONE_KEY, SITE_ZONE_KINDS, SITE_ZONE_STAGE_KEY, SITE_ZONE_TO_KEY,
  elementsOfKind, isPlannedDate, isReadonlyArray, isSiteZoneKind, layoutCoordinateText, readSiteZones, siteZoneCentre, siteZoneMarkOf, siteZoneSeries,
  siteZoneStageWindow, siteZoneWindowProblems, type ModelState, type SiteZoneFeature, type SiteZoneKind, type SiteZoneStage,
} from "@permitzip/bim-kernel";
import { describeLayoutBasis, layoutBasisOf, layoutPointToSite } from "@permitzip/bim-kernel/formats";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { scriptSiteZoneCopy, type ScriptSiteZone } from "./output";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf, withWorkingEdits } from "./working";

/**
 * Site safety zones for a worker or equipment tracking system: restricted
 * areas, hazards, muster points and level boundaries read from the model
 * (`civil.safetyZones`), marked with `civil.markSafetyZone`, and written as
 * GeoJSON with `documents.exportModel(ctx, { format: "site-zones-geojson", zones })`.
 */

export interface SafetyZonesSpec {
  /** Which kinds to read. Omitted: all four. */
  readonly include?: readonly SiteZoneKind[];
  /** Level ids or names. Omitted: every level. */
  readonly levels?: readonly string[];
}
const SAFETY_ZONES_OPTIONS = knownOptionKeys<SafetyZonesSpec>({ include: true, levels: true });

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
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("civil.safetyZones takes { include?, levels? }.");
  assertKnownOptions(spec, SAFETY_ZONES_OPTIONS, "civil.safetyZones");
  return readZoneSet(ctx, spec, "civil.safetyZones", false, (set) => set);
}

const STAGE_READ = "construction_stage";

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
  const slice = sliceOf(ctx);
  const stagesUnread = slice !== undefined && !sliceHoldsAll(slice, STAGE_READ);
  if (slice) {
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
    const found = layoutBasisOf(model);
    const basis = "basis" in found ? found.basis : null;
    const set: SafetyZoneSet = {
      items: read.features.map((f): SafetyZone => {
        const zone = scriptSiteZoneCopy(f);
        if (!basis) return { ...zone, site: null };
        const c = layoutPointToSite(basis, { ...siteZoneCentre(f), z: 0 });
        const elev = (mm: number) => r4(layoutPointToSite(basis, { x: 0, y: 0, z: mm }).elevation);
        return { ...zone, site: { centre: { easting: r4(c.easting), northing: r4(c.northing) }, bottom: elev(f.bottomMm), top: f.topMm === null ? null : elev(f.topMm) } };
      }),
      basis: basis ? describeLayoutBasis(basis) : null,
      unit: basis?.linearUnit ?? null,
      ...("problem" in found ? { basisProblem: found.problem } : {}),
      skipped: read.skipped,
    };
    return then(set, model, read.features);
  });
}

export interface SafetyZoneSeriesSpec extends SafetyZonesSpec {
  /** First day to cover, YYYY-MM-DD. Omitted: from the start, with an opening period before anything planned starts or stops. */
  readonly from?: string;
  /** Last day to cover, YYYY-MM-DD. Omitted: the last period runs on. */
  readonly to?: string;
}
const SERIES_OPTIONS = knownOptionKeys<SafetyZoneSeriesSpec>({ include: true, levels: true, from: true, to: true });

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
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("civil.safetyZoneSeries takes { include?, levels?, from?, to? }.");
  assertKnownOptions(spec, SERIES_OPTIONS, "civil.safetyZoneSeries");
  for (const [k, v] of [["from", spec.from], ["to", spec.to]] as const) {
    if (v !== undefined && (typeof v !== "string" || !isPlannedDate(v))) throw new ScriptRunError(`civil.safetyZoneSeries ${k} is a date written YYYY-MM-DD, not ${JSON.stringify(v)}.`);
  }
  if (spec.from !== undefined && spec.to !== undefined && spec.to < spec.from) throw new ScriptRunError(`civil.safetyZoneSeries ends (${spec.to}) before it starts (${spec.from}).`);
  const { include, levels } = spec;
  return readZoneSet(ctx, { ...(include !== undefined ? { include } : {}), ...(levels !== undefined ? { levels } : {}) }, "civil.safetyZoneSeries", true, (set, model, features) => {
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
    if (!z || typeof z !== "object" || !isReadonlyArray(z.polygons) || !isReadonlyArray(z.sourceIds)) throw new ScriptRunError(`documents.exportModel zones: zone ${i + 1} isn't one civil.safetyZones returned.`);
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
