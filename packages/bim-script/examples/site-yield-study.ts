/**
 * Site yield study on the Showcase's Parcel B-1: the most floor area and
 * homes its zoning envelope allows, with every step and where it came from.
 * The controls are made up for this example and say so. The FAR is the one
 * stored on the parcel and is not marked verified, so the study reports
 * not_checked with its figures, the way the C-118 sheet does. A second run
 * leaves the coverage limit out to show that a missing input stops the
 * study instead of falling back to a default. Reads only; writes nothing.
 *
 * Run: npm run example -- site-yield-study --showcase
 */
import { defineScript, civil, units } from "@permitzip/bim-script";

const table = "Synthetic C-2 zoning table for the Showcase (made-up figures)";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["zone"] },
  parameters: {},
  run(ctx) {
    ctx.label("Work the site yield of Parcel B-1");
    const study = civil.yieldStudy(ctx, "civil-parcel-1", {
      display: "imperial",
      controls: {
        maxHeight: { value: units.ft(65), source: table + ", maximum height", verified: true },
        maxFar: { fromParcel: true },
        maxCoveragePct: { value: 60, source: table + ", maximum lot coverage", verified: true },
      },
      floorToFloor: { ground: units.ft(15), typical: units.ft(10.5) },
      efficiency: 0.82,
      unitSize: units.of("area", 850, "ft2"),
      parkingPerUnit: 1,
      basis: "Showcase test-fit assumptions (made up)",
    });
    ctx.report("Parcel B-1 yield", study);
    // Without the Showcase's parcel and setback zone there is nothing to work: the study says so.
    if (study.state === "blocked") return;

    const incomplete = civil.yieldStudy(ctx, "civil-parcel-1", {
      display: "metric",
      controls: {
        maxHeight: { value: units.m(19.8), source: table + ", maximum height", verified: true },
        maxFar: { fromParcel: true },
      },
      floorToFloor: { ground: units.m(4.5), typical: units.m(3.2) },
      efficiency: 0.82,
      unitSize: units.of("area", 79, "m2"),
    });
    ctx.report("Without a coverage limit", { state: incomplete.state, missing: incomplete.missing, grossArea: incomplete.grossArea });
  },
});
