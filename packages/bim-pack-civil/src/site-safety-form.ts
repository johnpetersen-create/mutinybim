// SPDX-License-Identifier: Apache-2.0
import {
  describeLayoutBasis, formScheduleSupport, layoutBasisOf, layoutCoordinateText, layoutPointToSite,
  readSiteZones, siteZoneCentre, siteZoneSeries, type FormScheduleDef, type FormTemplate, type SiteZoneFeature,
} from "@permitzip/bim-kernel";

/**
 * C-120: the site safety zones a tracking system loads, read from the model
 * on every redraw. A zone, space or slab marked with `site_safety.zone` is one
 * row (every boundary slab on a level makes one row), with its floor range and
 * where it is in the saved survey system. The site-safety-zones example writes
 * the same zones as GeoJSON.
 */

const template: FormTemplate = {
  name: "Site safety zones", title: "Site safety zones", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    { heading: "ZONE", value: "{name}", widthMm: 62 },
    { heading: "KIND", value: "{kind}", widthMm: 26 },
    { heading: "LEVEL", value: "{level}", widthMm: 20 },
    { heading: "BOTTOM", value: "{bottom}", widthMm: 20, align: "right" },
    { heading: "TOP", value: "{top}", widthMm: 20, align: "right" },
    { heading: "WINDOW", value: "{window}", widthMm: 44 },
    { heading: "OUTLINES", value: "{outlines}", widthMm: 20, align: "right" },
    { heading: "CENTRE E", value: "{easting}", widthMm: 30, align: "right" },
    { heading: "CENTRE N", value: "{northing}", widthMm: 30, align: "right" },
  ] },
};

const KIND_WORDS: Readonly<Record<SiteZoneFeature["kind"], string>> = { restricted: "Restricted", hazard: "Hazard", muster: "Muster point", level_boundary: "Level boundary" };

export const SITE_SAFETY_ZONES_FORM: FormScheduleDef = {
  kind: "civil.site_safety_zones", label: template.name, template,
  readOnlyHint: "Mark a zone, space or slab with site_safety.zone (civil.markSafetyZone), or edit its outline, level or the survey basis.",
  evaluate(model, def) {
    const problem = (reason: string) => formScheduleSupport.empty(def, "SITE SAFETY ZONES", reason);
    const found = layoutBasisOf(model);
    if ("problem" in found) return problem(found.problem);
    const { features, skipped } = readSiteZones(model);
    if (features.length === 0) return {
      ...problem(skipped[0] ?? "Nothing in this model is marked as a site safety zone. Mark a zone, space or slab with site_safety.zone."),
      notes: skipped.slice(1),
    };
    const elev = (mm: number) => layoutCoordinateText(layoutPointToSite(found.basis, { x: 0, y: 0, z: mm }).elevation);
    const rows = features.map((f) => {
      const c = layoutPointToSite(found.basis, { ...siteZoneCentre(f), z: 0 });
      const cells: Readonly<Record<string, string>> = {
        name: f.name, kind: KIND_WORDS[f.kind], level: f.levelName,
        bottom: elev(f.bottomMm), top: f.topMm === null ? "OPEN" : elev(f.topMm),
        window: f.window ? `${f.window.from ?? "…"} to ${f.window.to ?? "…"}` : "ALWAYS",
        outlines: String(f.polygons.length),
        easting: layoutCoordinateText(c.easting), northing: layoutCoordinateText(c.northing),
      };
      return { ids: f.sourceIds, value: (key: string) => cells[key] ?? "" };
    });
    const form = formScheduleSupport.listForm(model, def, rows);
    return { ...form, notes: [...form.notes, ...skipped], title: `${form.title} (${found.basis.linearUnit}, elevations ${found.basis.verticalDatum ?? "from the project base point"})`, footer: `${describeLayoutBasis(found.basis)}.` };
  },
};

/**
 * C-129: the same zones period by period, as the 4D schedule plans them. A row
 * is a stretch of days with the same zones in force and the same construction
 * stages on site; it names what starts and what ends against the row above, so
 * a site manager can see which zone file the tracking system should hold on a
 * given day. Read from the model on every redraw: move a stage's planned dates
 * and the zones that follow it move with them.
 */
const seriesTemplate: FormTemplate = {
  name: "Site safety zones by period", title: "Site safety zones by period", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    { heading: "FROM", value: "{from}", widthMm: 24 },
    { heading: "UNTIL", value: "{until}", widthMm: 24 },
    { heading: "STAGES ON SITE", value: "{stages}", widthMm: 80 },
    { heading: "IN FORCE", value: "{count}", widthMm: 18, align: "right" },
    { heading: "STARTS", value: "{starts}", widthMm: 63 },
    { heading: "ENDS", value: "{ends}", widthMm: 63 },
  ] },
};

export const SITE_SAFETY_ZONE_SERIES_FORM: FormScheduleDef = {
  kind: "civil.site_safety_zone_series", label: seriesTemplate.name, template: seriesTemplate,
  readOnlyHint: "Give a zone a window or a construction stage to follow (civil.markSafetyZone), or move the stage's planned dates.",
  evaluate(model, def) {
    const problem = (reason: string) => formScheduleSupport.empty(def, "SITE SAFETY ZONES BY PERIOD", reason);
    const { features, skipped } = readSiteZones(model);
    if (features.length === 0) return {
      ...problem(skipped[0] ?? "Nothing in this model is marked as a site safety zone. Mark a zone, space or slab with site_safety.zone."),
      notes: skipped.slice(1),
    };
    const periods = siteZoneSeries(model, features);
    // A zone left out (say, one following an undated stage) is named here too,
    // one line per zone: a single line would widen the table with every zone left out.
    if (periods.length === 0) {
      const below = skipped.length ? " Not exported: see the lines below." : "";
      return { ...problem(`No zone has a window and no construction stage has planned dates, so every zone is in force all the time: see C-120.${below}`), notes: skipped };
    }
    const names = new Map(features.map((f) => [f.id, f.name]));
    const list = (ids: readonly string[]) => (ids.length ? ids.map((id) => names.get(id) ?? id).join("; ") : "—");
    let before: readonly string[] = [];
    const rows = periods.map((p) => {
      const now = new Set(p.featureIds);
      const was = new Set(before);
      const cells: Readonly<Record<string, string>> = {
        from: p.from ?? "START", until: p.until ?? "ON",
        stages: p.stages.length ? p.stages.map((st) => st.name).join("; ") : "NONE",
        count: String(p.featureIds.length),
        starts: list(p.featureIds.filter((id) => !was.has(id))),
        ends: list(before.filter((id) => !now.has(id))),
      };
      before = p.featureIds;
      return { ids: features.filter((f) => now.has(f.id)).flatMap((f) => f.sourceIds), value: (key: string) => cells[key] ?? "" };
    });
    const form = formScheduleSupport.listForm(model, def, rows);
    const found = layoutBasisOf(model);
    const basis = "problem" in found ? `No zone file can be written yet: ${found.problem}` : `${describeLayoutBasis(found.basis)}.`;
    return { ...form, notes: [...form.notes, ...skipped], footer: `Planned dates only, never what was built. ${basis}` };
  },
};
