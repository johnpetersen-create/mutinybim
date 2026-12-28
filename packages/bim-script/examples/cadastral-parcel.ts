// SPDX-License-Identifier: Apache-2.0
/**
 * Bring a parcel boundary from a survey file into the model.
 *
 * The script sets a made-up project base point and a projected CRS (NAD83
 * State Plane, US survey feet), then reads a 100 ft by 60 ft parcel given as
 * WKT in that CRS. The file must be in the site's CRS: nothing is
 * reprojected or fetched. An optional SHA-512 recorded when the file came in
 * is checked first. The review reports the corners, area and perimeter, and
 * proposes keeping the parcel as one civil.parcel zone: a normal edit, saved
 * only when the person applies the run.
 * npm run example -- cadastral-parcel
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const PARCEL = "POLYGON ((1500010 2000020, 1500110 2000020, 1500110 2000080, 1500010 2000080, 1500010 2000020))";
/** Recorded when the file was received. A changed file is refused. */
const PARCEL_DIGEST = "sha512:ff7c01540dbc4c68afd0d5dde967fe29f00e9b91d5ab32246cc073fe26306eebf8f252958ba8672b62d0c9f48c03f1f1f2054aea66c86419fc80e6a5e42cf2ab";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // The parcel's grid positions are near this made-up base point.
    ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 1_500_000 * FTUS, northSouth: 2_000_000 * FTUS, elevation: 0 } });
    building.setSiteCrs(ctx, { crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS" });
    const review = await civil.reviewCadastralParcel(ctx, {
      text: PARCEL, fileName: "SYN-0001.wkt", crsCode: "EPSG:2283", digest: PARCEL_DIGEST,
      keepOnLevel: level, zoneId: "parcel-syn-0001", zoneName: "Parcel SYN-0001 (survey file)",
    });
    ctx.report("Cadastral parcel", {
      vertices: review.vertices, areaM2: review.areaM2, perimeterM: review.perimeterM,
      planCornersMm: review.model, proposedZone: review.proposedZone?.zoneId ?? null, note: review.note,
    });
    ctx.label(`Parcel SYN-0001: ${review.areaM2} m², proposed as a parcel zone`);
  },
});
