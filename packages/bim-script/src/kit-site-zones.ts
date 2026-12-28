// SPDX-License-Identifier: Apache-2.0
import {
  MAX_ELEMENT_IDS_PER_EDIT, SITE_ZONE_FROM_KEY, SITE_ZONE_KEY, SITE_ZONE_KINDS, SITE_ZONE_TO_KEY, elementsOfKind, isReadonlyArray, isSiteZoneKind,
  layoutCoordinateText, readSiteZones, siteZoneCentre, siteZoneMarkOf, siteZoneWindowProblems, type SiteZoneKind,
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
  let kinds: SiteZoneKind[] | undefined;
  if (spec.include !== undefined) {
    if (!isReadonlyArray(spec.include) || spec.include.length === 0) throw new ScriptRunError(`civil.safetyZones include names at least one kind: ${SITE_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}. Leave it out for all of them.`);
    const bad = spec.include.filter((k) => !isSiteZoneKind(k));
    if (bad.length) throw new ScriptRunError(`civil.safetyZones can't include ${bad.map((k) => JSON.stringify(k)).join(", ")}: use ${SITE_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}.`);
    kinds = [...new Set(spec.include)];
  }
  if (spec.levels !== undefined && (!isReadonlyArray(spec.levels) || spec.levels.length === 0 || spec.levels.some((l) => typeof l !== "string" || !l.trim()))) {
    throw new ScriptRunError("civil.safetyZones levels names at least one level by id or name. Leave it out for every level.");
  }
  const slice = sliceOf(ctx);
  if (slice) {
    const unread = READ_KINDS.filter((k) => !sliceHoldsAll(slice, k));
    if (unread.length) {
      throw new ScriptReadError(slice.areaOnly
        ? "civil.safetyZones needs every marked zone in the model, and only one area was read. Run the script again without a level or zone filter."
        : `civil.safetyZones reads every marked zone, space and slab, and this script's reads don't bring all of ${unread.join(", ")}. Add reads: { levels: true, kinds: ["site", "zone", "space", "slab", "room"] }.`);
    }
  }
  return onWorking(ctx, "civil.safetyZones", (model): SafetyZoneSet => {
    let levelIds: string[] | undefined;
    if (spec.levels) {
      const levels = elementsOfKind(model.elements, "level");
      levelIds = spec.levels.map((want) => {
        const w = want.trim();
        const hit = levels.find((l) => l.id === w) ?? levels.find((l) => l.name.toLowerCase() === w.toLowerCase());
        if (!hit) throw new ScriptRunError(`civil.safetyZones: level "${want}" was not found.`);
        return hit.id;
      });
    }
    const read = readSiteZones(model, { ...(kinds ? { kinds } : {}), ...(levelIds ? { levelIds } : {}) });
    const found = layoutBasisOf(model);
    const basis = "basis" in found ? found.basis : null;
    return {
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
  });
}

/** The zones of a zone set as an export request carries them. */
export function safetyZonesForExport(zones: SafetyZoneSet | readonly ScriptSiteZone[]): ScriptSiteZone[] {
  const rows = isReadonlyArray(zones) ? zones : zones?.items;
  if (!isReadonlyArray(rows) || rows.length === 0) throw new ScriptRunError("documents.exportModel zones: give the result of civil.safetyZones (with at least one zone), or its items.");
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
  /** Replace a different kind or window already stored. Default false: that is refused. */
  readonly replace?: boolean;
}
const MARK_OPTIONS = knownOptionKeys<MarkSafetyZoneSpec>({ ids: true, kind: true, from: true, to: true, replace: true });

/**
 * Marks zones, spaces or slabs as site safety zones (`site_safety.zone`, and the
 * window as `site_safety.from` / `site_safety.to`). A different kind or window
 * already stored is refused unless `replace: true`; a window left out keeps the
 * one stored.
 */
export function markSafetyZone(ctx: ScriptContext, spec: MarkSafetyZoneSpec): readonly string[] {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError('civil.markSafetyZone takes { ids, kind, from?, to?, replace? }.');
  assertKnownOptions(spec, MARK_OPTIONS, "civil.markSafetyZone");
  if (!isReadonlyArray(spec.ids) || spec.ids.length === 0 || spec.ids.some((id) => typeof id !== "string" || !id.trim())) throw new ScriptRunError("civil.markSafetyZone needs ids: the zones, spaces or slabs to mark.");
  if (new Set(spec.ids).size !== spec.ids.length) throw new ScriptRunError("civil.markSafetyZone lists an id twice.");
  if (!isSiteZoneKind(spec.kind)) throw new ScriptRunError(`civil.markSafetyZone kind is one of ${SITE_ZONE_KINDS.map((k) => `"${k}"`).join(", ")}.`);
  if (spec.replace !== undefined && typeof spec.replace !== "boolean") throw new ScriptRunError("civil.markSafetyZone replace is true or false.");
  const windowProblems = siteZoneWindowProblems({ from: spec.from, to: spec.to });
  if (windowProblems.length) throw new ScriptRunError(`civil.markSafetyZone: ${windowProblems.join("; ")}.`);
  const replace = spec.replace === true;
  const ids = onWorking(ctx, "civil.markSafetyZone", (model) => spec.ids.map((id) => {
    const el = model.elements[id];
    if (!el) throw new ScriptRunError(`civil.markSafetyZone: ${id} was not found. Add its kind to reads.kinds.`);
    if (el.kind !== "zone" && el.kind !== "space" && el.kind !== "slab") throw new ScriptRunError(`civil.markSafetyZone: ${id} is a ${el.kind}; mark a zone, a space or a slab.`);
    if (el.kind === "slab" && spec.kind !== "level_boundary") throw new ScriptRunError(`civil.markSafetyZone: ${id} is a slab, which can only mark a level boundary.`);
    const values = (Reflect.get(el, "values") ?? {}) as Readonly<Record<string, unknown>>;
    const had = siteZoneMarkOf(el);
    if (had !== undefined && had !== spec.kind && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} is already marked ${JSON.stringify(had)}. Pass replace: true to make it ${spec.kind}.`);
    const from = spec.from ?? values[SITE_ZONE_FROM_KEY];
    const to = spec.to ?? values[SITE_ZONE_TO_KEY];
    for (const [key, given] of [[SITE_ZONE_FROM_KEY, spec.from], [SITE_ZONE_TO_KEY, spec.to]] as const) {
      const stored = values[key];
      if (given !== undefined && stored !== undefined && stored !== given && !replace) throw new ScriptRunError(`civil.markSafetyZone: ${id} already has ${key} ${JSON.stringify(stored)}. Pass replace: true to change it.`);
    }
    const merged = siteZoneWindowProblems({ from, to });
    if (merged.length) throw new ScriptRunError(`civil.markSafetyZone: with what ${id} already stores, ${merged.join("; ")}.`);
    return id;
  }));
  const values = { [SITE_ZONE_KEY]: spec.kind, ...(spec.from !== undefined ? { [SITE_ZONE_FROM_KEY]: spec.from } : {}), ...(spec.to !== undefined ? { [SITE_ZONE_TO_KEY]: spec.to } : {}) };
  withWorkingEdits(ctx, "civil.markSafetyZone", () => {
    for (let i = 0; i < ids.length; i += MAX_ELEMENT_IDS_PER_EDIT) {
      ctx.edit({ type: "set_element_values", elementIds: ids.slice(i, i + MAX_ELEMENT_IDS_PER_EDIT), values });
    }
  });
  return ids;
}
