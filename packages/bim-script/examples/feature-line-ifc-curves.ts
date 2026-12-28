/**
 * Grading feature lines as IFC 3D curves: reads which Showcase feature lines
 * an IFC file writes as true 3D curves (an IfcPolyline in an Axis / Curve3D
 * representation, placed in its storey), with each curve's points and 3D
 * length, the way Showcase C-112 prints them. The answer comes from the same
 * face the export writes from, so it and the file agree point for point.
 *
 * It then adds a trial swale whose last point has no height. Its plan can
 * still be drawn, but that height is not a surveyed one, so the file would
 * keep the swale's name with no curve: the read says which point and why.
 * Last, it places the live table on a new sheet and queues the IFC export.
 *
 * Run: npm run example -- feature-line-ifc-curves --showcase
 */
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["civil.feature_line", "civil.grading_surface", "sheet"] },
  parameters: {},
  notes: { publicNote: "Read which grading feature lines an IFC file writes as 3D curves, show a line with an unstated height left without one, and place the live table on a sheet." },
  run(ctx) {
    ctx.label("Check grading feature lines as IFC 3D curves");
    const before = civil.featureLineExchange(ctx);
    if (before.lines.length === 0) {
      ctx.report("Feature lines in an IFC file", "Draw a feature line with civil.featureLine to try this example.");
      return;
    }
    // A trial swale: the first point has an elevation, the second a grade from it, the last nothing.
    const swale = civil.featureLine(ctx, {
      id: "fl-trial-swale", name: "Trial Swale", role: "swale", level: "Level 1",
      vertices: [
        { x: units.ft(80), y: units.ft(-20), elevation: units.ft(-0.6) },
        { x: units.ft(60), y: units.ft(-20), gradePctFromPrev: -1.5 },
        { x: units.ft(40), y: units.ft(-20) },
      ],
    });
    const trial = civil.featureLineExchange(ctx, { featureLineIds: [swale, "fl-south-swale"] });
    const sheet = documents.sheet(ctx, { number: "C-113", name: "FEATURE LINE CURVES (LIVE)", discipline: "civil" });
    const block = civil.placeFeatureLineExchange(ctx, sheet, { x: units.mm(45), y: units.mm(60) }, {
      featureLineIds: [swale, "fl-south-swale"], title: "TRIAL SWALE BESIDE THE SOUTH SWALE",
    });
    documents.exportModel(ctx, { format: "ifc", fileName: "site.ifc" });
    ctx.report("Feature lines in an IFC file", {
      before: { curves: before.curves, withoutCurve: before.withoutCurve },
      trial: trial.lines.map((l) => (l.curve
        ? { id: l.id, curve: true, points: l.points.length, lengthFt: Math.round(units.in_(l.length, "ft") * 100) / 100 }
        : { id: l.id, curve: false, reason: l.reason })),
      block,
    });
  },
});
