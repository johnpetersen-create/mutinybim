// SPDX-License-Identifier: Apache-2.0
/**
 * Parcel B-1 from a made-up surveyor's WKT file, read on the Showcase (sheet C-133).
 *
 * The file gives the parcel in the site's saved grid: EPSG:2283, US survey
 * feet, grid scale 0.99995. The read places it through the site frame and
 * compares it with the parcel C-100 draws. Its north-east corner is 0.02 ft
 * east of the drawn one: a real gap, inside the 10 mm tolerance. Reads only.
 * Run: npm run example -- showcase-cadastral-parcel --showcase
 */
import { civil, defineScript, units } from "@permitzip/bim-script";

const TEXT = "POLYGON ((-43.997712 -35.998128, 255.986688 -35.998128, 256.006688 103.994592, -43.997712 103.994592, -43.997712 -35.998128))";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    // Without the Showcase's drawn parcel there is nothing to compare: say so and stop.
    if (!ctx.model.ofKind("zone").some((z) => z.id === "civil-parcel-1")) {
      ctx.report("C-133 parcel review", "No Parcel B-1 here. Run this on the Showcase.");
      return;
    }
    const review = await civil.reviewCadastralParcel(ctx, {
      text: TEXT, fileName: "parcel-b1-survey.wkt", crsCode: "EPSG:2283",
      compareZoneId: "civil-parcel-1", tolerance: units.mm(10),
    });
    ctx.report("C-133 parcel review", {
      vertices: review.vertices, areaM2: review.areaM2, perimeterM: review.perimeterM,
      gridScaleFactor: review.gridScaleFactor, comparison: review.comparison, proposedZone: review.proposedZone,
    });
    ctx.label(`Parcel B-1 survey file: ${review.comparison?.maxGapMm} mm from the drawn parcel`);
  },
});
