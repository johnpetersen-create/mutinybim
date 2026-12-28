// SPDX-License-Identifier: Apache-2.0
import {
  describeLayoutBasis, formScheduleSupport, layoutBasisOf, layoutCoordinateText, layoutPointToSite,
  readSiteZones, siteZoneCentre, type FormScheduleDef, type FormTemplate, type SiteZoneFeature,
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
    if (features.length === 0) return problem(skipped[0] ?? "Nothing in this model is marked as a site safety zone. Mark a zone, space or slab with site_safety.zone.");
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
    const notSent = skipped.length ? ` Not exported: ${skipped.join(" ")}` : "";
    return { ...form, title: `${form.title} (${found.basis.linearUnit}, elevations ${found.basis.verticalDatum ?? "from the project base point"})`, footer: `${describeLayoutBasis(found.basis)}.${notSent}` };
  },
};
