/**
 * Site yield sheet: places Parcel B-1's yield study on a sheet as a live
 * calculation block, the way Showcase C-118 shows it. The block stores the
 * parcel and the stated controls, never the figures: each time the sheet
 * draws or prints it works the same read as civil.yieldStudy on the model
 * as it is. The script then raises the parcel's stored FAR and reads the
 * study again, to show the figures the block now prints. The controls are
 * made up for this example and say so.
 *
 * Run: npm run example -- site-yield-sheet --showcase
 */
import { defineScript, civil, documents, units, type CivilYieldStudySpec } from "@permitzip/bim-script";

const table = "Synthetic C-2 zoning table for the Showcase (made-up figures)";

const study: CivilYieldStudySpec = {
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
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["zone", "sheet"] },
  parameters: {},
  notes: { publicNote: "Place Parcel B-1's site yield study on a sheet as a live block, then raise the parcel's FAR to show the block follow it." },
  run(ctx) {
    ctx.label("Place Parcel B-1's live yield study on a sheet");
    const before = civil.yieldStudy(ctx, "civil-parcel-1", study);
    // Without the Showcase's parcel and setback zone there is nothing to place.
    if (before.state === "blocked") {
      ctx.report("Parcel B-1 yield", { state: before.state, reasons: before.reasons });
      return;
    }
    const sheet = documents.sheet(ctx, { number: "C-119", name: "SITE YIELD (LIVE)", discipline: "civil" });
    const block = civil.placeYieldStudy(ctx, sheet, { x: units.mm(45), y: units.mm(60) }, "civil-parcel-1", study, { title: "PARCEL B-1 SITE YIELD" });
    // A changed zoning control: the block needs no edit to print the new figures.
    civil.setZoningRequirements(ctx, "civil-parcel-1", { maxFar: 1 });
    const after = civil.yieldStudy(ctx, "civil-parcel-1", study);
    ctx.report("Live yield block", {
      block,
      before: { units: before.units, binding: before.binding },
      after: { units: after.units, binding: after.binding, bindingMessage: after.bindingMessage },
    });
  },
});
