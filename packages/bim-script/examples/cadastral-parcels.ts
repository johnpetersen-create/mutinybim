// SPDX-License-Identifier: Apache-2.0
/**
 * Bring several lots from one survey file into the model, for lot consolidation.
 *
 * The script sets a made-up project base point and a projected CRS (NAD83
 * State Plane, US survey feet), then reads three adjoining 50 ft by 60 ft lots
 * given as one WKT MULTIPOLYGON in that CRS. Each lot is placed through the
 * site frame and reported on its own. Every lot was read, so the review
 * proposes one civil.parcel zone per lot: normal edits, saved only when the
 * person applies the run. A lot turned away (a hole, a self-crossing ring)
 * would be reported with its reason, and nothing would be proposed.
 * npm run example -- cadastral-parcels
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const lot = (west: number) => `((${west} 2000020, ${west + 50} 2000020, ${west + 50} 2000080, ${west} 2000080, ${west} 2000020))`;
const LOTS = `MULTIPOLYGON (${[1500010, 1500060, 1500110].map(lot).join(", ")})`;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // The lots' grid positions are near this made-up base point.
    ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 1_500_000 * FTUS, northSouth: 2_000_000 * FTUS, elevation: 0 } });
    building.setSiteCrs(ctx, { crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS" });
    const review = await civil.reviewCadastralParcels(ctx, { text: LOTS, fileName: "SYN-LOTS.wkt", crsCode: "EPSG:2283", keepOnLevel: level });
    ctx.report("Cadastral lots", {
      features: review.features, read: review.read, refused: review.refused, totalAreaM2: review.totalAreaM2,
      overlaps: review.overlaps,
      lots: review.parcels.map((p) => ({ index: p.index, status: p.status, areaM2: p.parcel?.areaM2 ?? null, reason: p.reason ?? null, proposedZone: p.proposedZone?.name ?? null })),
      note: review.note,
    });
    ctx.label(`${review.read} lots read, ${review.totalAreaM2} m² together, proposed as parcel zones`);
  },
});
