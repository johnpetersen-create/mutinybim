// SPDX-License-Identifier: Apache-2.0
/**
 * Site safety zones period by period over the 4D schedule, for a tracking
 * system that loads one zone file per period. On Showcase, sheet C-129 lists
 * the same periods.
 *
 * A zone is in force for its own window (`site_safety.from` / `to`) or while
 * the construction stage it follows is planned on site (`site_safety.stage`,
 * set with civil.markSafetyZone({ ids, kind, stage })). A new period starts
 * each day a zone's window opens or a stage is planned to start, and the day
 * after one closes or finishes. Each period names the stages on site and the
 * zones in force.
 *
 * The script reports every period, then writes the zone file for the period
 * that holds `on`: GeoJSON in the saved projected coordinate system, as the
 * site-safety-zones example writes it, with each zone's window and the stage
 * it follows. A model with no saved survey basis gets the periods and a
 * sentence saying what to set, and no file.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- site-safety-zone-series --showcase`.
 */
import { civil, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "zone", "space", "room", "slab", "construction_stage"] },
  parameters: {
    on: { type: "text", label: "Day whose zone file to write (YYYY-MM-DD)", default: "2026-05-01", maxLength: 10 },
  },
  run(ctx, { on }) {
    // Validate the calendar day before comparing it with period boundaries.
    // A bounded read also finds permanent zones on a site with no dated work.
    const selected = civil.safetyZoneSeries(ctx, { from: on, to: on }).periods[0];
    const series = civil.safetyZoneSeries(ctx);
    const periods = series.periods.length || !selected?.items.length
      ? series.periods
      : [{ ...selected, from: null, until: null }];
    ctx.report("Site safety zones by period", periods.map((p) => ({
      from: p.from ?? "start", until: p.until ?? "on",
      stages: p.stages.map((s) => s.name),
      zones: p.items.map((z) => z.name),
    })));
    if (series.zones.skipped.length) ctx.report("Not exported", series.zones.skipped);
    const period = periods.find((p) => (p.from === null || p.from <= on) && (p.until === null || on <= p.until));
    if (!period || period.items.length === 0) {
      ctx.report("Zone file", `No zone is in force on ${on}.`);
      return;
    }
    ctx.report(`In force on ${on}`, period.items.map((z) => ({ zone: z.name, kind: z.kind, window: z.window ? `${z.window.from ?? "..."} to ${z.window.to ?? "..."}` : "always", stage: z.stage?.name ?? null })));
    if (series.zones.basisProblem) {
      ctx.report("Zone file", series.zones.basisProblem);
      return;
    }
    documents.exportModel(ctx, { format: "site-zones-geojson", zones: period, fileName: `site-safety-zones-${period.from ?? "start"}.geojson`, label: `Site safety zones from ${period.from ?? "the start"} (GeoJSON)` });
  },
});
