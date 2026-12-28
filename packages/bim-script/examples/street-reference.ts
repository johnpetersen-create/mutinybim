/**
 * Streets around a site from an OpenStreetMap export, as reference linework.
 *
 * The extract here is made up, in the form OpenStreetMap exports GeoJSON. It
 * stands in for a file you export yourself, so the example runs offline and
 * gives the same answer each time. For real data, credit "© OpenStreetMap
 * contributors", give the license "ODbL 1.0" and the day you exported it.
 *
 * It places the streets within 1,000 ft of the site, reads them back, then
 * corrects the site's longitude to show that the streets go out of date, and
 * places them again. The street list prints on sheet C-115.
 *
 * It sets the site's location, so run it on a blank model or a copy.
 *
 * Run: npm run example -- street-reference
 */
import { building, civil, defineScript, documents, units } from "@permitzip/bim-script";

const { ft } = units;

/** Made-up streets near 40° N, 75° W. One is only proposed. */
const EXTRACT = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", id: "way/1001", properties: { highway: "primary", name: "Sample Avenue" }, geometry: { type: "LineString", coordinates: [[-75.006, 40.0015], [-74.9995, 40.0015], [-74.994, 40.0018]] } },
    { type: "Feature", id: "way/1002", properties: { highway: "residential", name: "Example Street" }, geometry: { type: "LineString", coordinates: [[-74.9985, 40.0015], [-74.9985, 39.996]] } },
    { type: "Feature", id: "way/1003", properties: { highway: "service" }, geometry: { type: "LineString", coordinates: [[-74.9985, 39.9992], [-74.9995, 39.9992]] } },
    { type: "Feature", id: "way/1004", properties: { highway: "proposed", name: "Future Way" }, geometry: { type: "LineString", coordinates: [[-75.001, 40.001], [-75.001, 39.999]] } },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "sheet", "civil.street_reference"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Place streets from an OpenStreetMap export as reference linework and list where they came from." });
    const level = building.level(ctx, { name: "Site", elevation: ft(0) });
    const site = { latitudeDeg: 40, longitudeDeg: -75, elevation: ft(100), timeZoneOffsetHours: -5, label: "Sample site" };
    building.setSiteLocation(ctx, { location: site });

    const streets = {
      id: "sample-streets", name: "Streets around the site", geoJson: EXTRACT, level, radius: ft(1000),
      source: { attribution: "Sample streets, made up for this example", license: "Apache-2.0", extractedOn: "2026-12-01" },
    };
    const id = civil.importStreetReference(ctx, streets);
    const read = () => civil.streetReferences(ctx).find((s) => s.id === id);
    const placed = read();
    ctx.report("Placed", {
      streets: placed?.streets.map((s) => ({ id: s.sourceId, name: s.name, class: s.roadClass, feet: Math.round(units.in_(s.length, "ft")) })),
      leftOut: placed?.leftOut, surveyed: placed?.surveyed,
    });

    building.setSiteLocation(ctx, { location: { ...site, longitudeDeg: -75.0002 } });
    const moved = read();
    civil.importStreetReference(ctx, { ...streets, replace: true });
    const again = read();
    ctx.report("After correcting the longitude", { before: moved?.status, afterImportingAgain: again?.status });

    const plan = documents.planView(ctx, { level, name: "Streets around the site", scale: 4800, discipline: "civil",
      crop: { from: { x: ft(-1050), y: ft(-1050) }, to: { x: ft(1050), y: ft(1050) } } });
    const sheet = documents.sheet(ctx, { number: "C-115", name: "STREETS AROUND THE SITE", discipline: "civil" });
    documents.place(ctx, sheet, plan, { x: units.mm(95), y: units.mm(110) });
    civil.placeStreetReference(ctx, sheet, { x: units.mm(182), y: units.mm(20) }, id, { textSize: units.mm(1.8) });
  },
});
