// SPDX-License-Identifier: Apache-2.0
/**
 * Site safety zones for a worker or equipment tracking system: restricted
 * areas, hazards, muster points and the outline of each floor, written as
 * GeoJSON in the model's saved survey system so the tracking system can load
 * them as geofences. On Showcase, sheet C-120 lists the same zones.
 *
 * A zone, space or slab is a site safety zone when its value
 * `site_safety.zone` says which kind (civil.markSafetyZone sets it, with an
 * optional time window or a construction stage to follow). Each zone carries its floor range: an outline zone's
 * own bottom and top, otherwise its level's floor up to the next storey.
 *
 * The coordinates are easting and northing in the saved projected coordinate
 * system, never WGS 84: the file's `mutinybim` block names the system, its
 * unit, the vertical datum and the model revision (it carries no digest of its
 * own; the host's export record carries the file's `sha384` digest). A model
 * with no saved survey basis gets the zones and a sentence saying what to set,
 * and no file.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- site-safety-zones --showcase`.
 */
import { civil, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "zone", "space", "room", "slab", "construction_stage"] },
  parameters: {},
  run(ctx) {
    const zones = civil.safetyZones(ctx);
    ctx.report("Site safety zones", zones.items.map((z) => ({
      zone: z.name, kind: z.kind, level: z.levelName, outlines: z.polygons.length,
      window: z.window ? `${z.window.from ?? "..."} to ${z.window.to ?? "..."}` : "always",
      ...(z.site ? { easting: z.site.centre.easting, northing: z.site.centre.northing, bottom: z.site.bottom, top: z.site.top ?? "open" } : {}),
    })));
    if (zones.skipped.length) ctx.report("Not exported", zones.skipped);
    if (zones.basisProblem) {
      ctx.report("Zone file", zones.basisProblem);
      return;
    }
    if (zones.items.length === 0) {
      ctx.report("Zone file", "Nothing is marked as a site safety zone. Mark a zone, space or slab with civil.markSafetyZone.");
      return;
    }
    ctx.report("Survey basis", `${zones.basis} (${zones.unit})`);
    documents.exportModel(ctx, { format: "site-zones-geojson", zones, fileName: "site-safety-zones.geojson", label: "Site safety zones (GeoJSON)" });
  },
});
