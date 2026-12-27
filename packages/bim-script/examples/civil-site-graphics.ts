/**
 * Civil site-plan colour and graphics, per view.
 *
 * Two plans of one site. The first keeps the overlay's standard graphics. The
 * second keeps coloured parcel and setback lines while hiding contours, fills,
 * hatching and zone labels:
 *
 * - colour and line weight per civil class come from the view's category
 *   overrides (`civil.parcel`, `civil.setback`, `civil.grading_surface`, …);
 * - `civil.setSitePlanGraphics` switches fills, outlines, hatching and labels,
 *   and `zoneStyles` restyles one zone;
 * - `drafting.line` takes a `colour` for hand-drawn linework.
 *
 * Sheets print the colours unless the project prints black only.
 *
 * Run it: `npm run example -- civil-site-graphics`.
 */
import { defineScript, units, building, documents, civil, drafting } from "@permitzip/bim-script";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "view"] },
  parameters: {},
  notes: { publicNote: "Lays out two civil site plans of one parcel: standard graphics, and coloured boundaries with contours and fills hidden." },
  run(ctx) {
    ctx.label("Civil site-plan colour and graphics controls");
    const level = building.level(ctx, { name: "Site", elevation: ft(0) });
    const parcel = civil.siteZone(ctx, { name: "Parcel", purpose: "civil.parcel", level, outline: [xy(0, 0), xy(120, 0), xy(120, 80), xy(0, 80)] });
    civil.siteZone(ctx, { name: "Setback", purpose: "civil.setback", level, outline: [xy(10, 10), xy(110, 10), xy(110, 70), xy(10, 70)] });
    civil.siteZone(ctx, { name: "Utility easement", purpose: "civil.easement", level, outline: [xy(0, 62), xy(120, 62), xy(120, 76), xy(0, 76)] });
    civil.siteZone(ctx, { name: "Drive", purpose: "civil.pavement_area", level, outline: [xy(44, 0), xy(68, 0), xy(68, 40), xy(44, 40)] });

    // Leave room above the north parcel line for each plan’s legend.
    const crop = { from: xy(-10, -10), to: xy(130, 102) };
    const standard = documents.planView(ctx, { level, name: "Site Plan - standard", scale: 120, discipline: "civil", crop });
    civil.setSitePlanGraphics(ctx, standard, { mode: "site_plan" });

    const boundaries = documents.planView(ctx, { level, name: "Site Plan - boundaries", scale: 120, discipline: "civil", crop });
    civil.setSitePlanGraphics(ctx, boundaries, {
      mode: "site_plan",
      showFills: false,
      showHatching: false,
      showZoneLabels: false,
      zoneStyles: { [parcel]: { colour: "#c2410c", weight: "heavy" } },
    });
    documents.setView(ctx, boundaries, {
      categoryOverrides: {
        "civil.setback": { colour: "#15803d", lineWeights: { projection: "wide" } },
        "civil.grading_surface": { visible: false },
      },
    });
    drafting.line(ctx, { view: boundaries, from: xy(10, 40), to: xy(44, 40), colour: "#1d4ed8", weight: "wide" });

    const sheet = documents.sheet(ctx, { number: "C-110", name: "Site Graphics", discipline: "civil", group: "Civil" });
    documents.place(ctx, sheet, standard, { x: units.mm(210), y: units.mm(275) });
    documents.place(ctx, sheet, boundaries, { x: units.mm(585), y: units.mm(275) });
  },
});
