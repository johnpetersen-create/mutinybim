// SPDX-License-Identifier: Apache-2.0
/**
 * What the ground, a tree and a neighbour each take from a terrace's winter sun.
 *
 * Sun is counted at a bench on 21 December five times: with nothing round it, then with a bank of ground, a tree
 * and a neighbouring block, each on its own, then with all three. Sheet A-1182 shows a live block of the count
 * with the ground and the tree. The block's size is typed with its source, because a block isn't in the model.
 *
 * All sizes here are made up. A clear day's geometry: no test against a planning or solar access rule.
 *
 * Run: npm run example -- sun-hours-context
 */
import { building, civil, defineScript, documents, units, type SunContextSpec } from "@permitzip/bim-script";

const { m, mm } = units;
// Clear of anything else in the model.
const X = 700_000, Y = 420_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
/** Level ground with a bank 14 m high, 28 m to the south. Northing, easting and height in metres. */
const rows = [[-60, 200], [-40, 200], [-28, 214], [-16, 200], [40, 200]].flatMap(([y = 0, z = 0]) => [-60, 60].map((x) => [Y / 1000 + y, X / 1000 + x, z]));
const faces = [1, 3, 5, 7].flatMap((a) => [[a, a + 1, a + 2], [a + 1, a + 3, a + 2]]);
const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="Sample bank"><Definition surfType="TIN"><Pnts>${rows.map((p, i) => `<P id="${i + 1}">${p.join(" ")}</P>`).join("")}</Pnts><Faces>${faces.map((f) => `<F>${f.join(" ")}</F>`).join("")}</Faces></Definition></Surface></Surfaces></LandXML>`;

export default defineScript({
  kind: "layout",
  // Anything in the model can cast a shadow.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Count the winter sun on a bench with the ground, a tree and a neighbouring block, one at a time and together." });
    if (!building.siteLocation(ctx).location) building.setSiteLocation(ctx, { location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, timeZoneOffsetHours: -5, label: "Sample site" } });
    const level = building.level(ctx, { name: "Sun context", elevation: m(200) });
    building.floor(ctx, { level, points: [at(0, 0), at(10_000, 0), at(10_000, 5000), at(0, 5000)], thickness: mm(150) });

    civil.importLandXml(ctx, { landXml, level });
    const ground = ctx.read<{ surfaces: { id: string; name: string }[] }>("civil.grading_surfaces").surfaces.find((x) => x.name === "Sample bank")?.id;
    if (!ground) throw new Error("The sample ground wasn't made.");
    civil.plant(ctx, { id: "sun-tree", species: "royal_palm", level, at: at(8000, -4000) });
    ctx.edit({ type: "set_element_class", elementIds: ["sun-tree"], classId: "civil.plant" });
    // Its stored height and mature spread are what cast shade, not how it is drawn.
    ctx.edit({ type: "set_element_values", elementIds: ["sun-tree"], values: { "civil.plant_height_ft": 26, "civil.plant_spread_ft": 16 } });

    const neighbors = [{ name: "West block", source: "Sample size for this example", footprint: [at(-20_000, -20_000), at(-10_000, -20_000), at(-10_000, 5000), at(-20_000, 5000)], base: m(200), height: m(12) }];
    const count = (context?: SunContextSpec) => {
      const read = building.sunHours(ctx, { date: "2027-12-21", places: [{ name: "Bench", at: at(5000, 1500), level, height: mm(450) }], ...(context ? { context } : {}) });
      return { hours: Math.round((read.places[0]?.hours ?? 0) * 10) / 10, counted: read.context?.counted.map((c) => `${c.name}: ${c.source}`) ?? [], notCounted: read.context?.notAssessed.length ?? 0 };
    };
    ctx.report("Nothing round it", count());
    ctx.report("With the ground", count({ ground }));
    ctx.report("With the tree", count({ trees: true }));
    ctx.report("With the neighbour", count({ neighbors }));
    ctx.report("With all three", count({ ground, trees: true, neighbors }));

    const plan = documents.planView(ctx, { level, name: "Sun context terrace", scale: 100, discipline: "architecture", crop: { from: at(-3000, -8000), to: at(13_000, 6000) } });
    const sheet = documents.sheet(ctx, { number: "A-1182", name: "TERRACE SUN WITH ITS SURROUNDINGS", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: mm(105), y: mm(95) });
    documents.placeCalcBlock(ctx, sheet, "architecture.sun_hours", { x: mm(205), y: mm(20) }, {
      title: "BENCH, 21 DECEMBER", options: { date: "2027-12-21", points: `Bench = ${X + 5000}, ${Y + 1500}, 450`, levelId: level, trees: true, ground },
    });
  },
});
