// SPDX-License-Identifier: Apache-2.0
/**
 * Parcel B-1 as two lots and an easement from one made-up survey GeoJSON, read on the Showcase (sheet C-140).
 *
 * The file is in the site's saved grid: EPSG:2283, US survey feet, grid scale
 * 0.99995. Each feature is read on its own. Lots B-1a and B-1b are read and
 * together make up Parcel B-1. The drainage easement has a hole, so it is
 * turned away with that reason, and the file is not kept. Reads only.
 * Run: npm run example -- showcase-cadastral-parcels --showcase
 */
import { civil, defineScript } from "@permitzip/bim-script";

const W = -43.997712;
const E = 255.986688;
const S = -35.998128;
const N = 103.994592;
const SPLIT = 105.994488;
const ring = (corners: readonly (readonly [number, number])[]) => [...corners, corners[0]];
const TEXT = JSON.stringify({
  type: "FeatureCollection",
  crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::2283" } },
  features: [
    { type: "Feature", properties: { name: "Lot B-1a" }, geometry: { type: "Polygon", coordinates: [ring([[W, S], [SPLIT, S], [SPLIT, N], [W, N]])] } },
    { type: "Feature", properties: { name: "Lot B-1b" }, geometry: { type: "Polygon", coordinates: [ring([[SPLIT, S], [E, S], [E, N], [SPLIT, N]])] } },
    {
      type: "Feature", properties: { name: "Drainage easement" },
      geometry: { type: "Polygon", coordinates: [ring([[W, S], [W + 20, S], [W + 20, S + 20], [W, S + 20]]), ring([[W + 5, S + 5], [W + 5, S + 15], [W + 15, S + 15], [W + 15, S + 5]])] },
    },
  ],
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    // The file is in the Showcase's saved grid; elsewhere the CRS check refuses it. Say so and stop.
    if (!ctx.model.ofKind("zone").some((z) => z.id === "civil-parcel-1")) {
      ctx.report("C-140 lots review", "No Parcel B-1 here. Run this on the Showcase.");
      return;
    }
    const review = await civil.reviewCadastralParcels(ctx, { text: TEXT, fileName: "parcel-b1-lots.geojson", crsCode: "EPSG:2283" });
    ctx.report("C-140 lots review", {
      features: review.features, read: review.read, refused: review.refused, totalAreaM2: review.totalAreaM2,
      lots: review.parcels.map((p) => ({ index: p.index, label: p.label, status: p.status, areaM2: p.parcel?.areaM2 ?? null, reason: p.reason ?? null })),
      note: review.note,
    });
    ctx.label(`Parcel B-1 survey file: ${review.read} lots read, ${review.refused} turned away`);
  },
});
