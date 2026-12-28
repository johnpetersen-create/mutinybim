// SPDX-License-Identifier: Apache-2.0
/**
 * Hours of direct sun on a terrace, in summer and winter.
 *
 * Builds a 10 m by 5 m terrace and counts the direct sun on it, and at a bench,
 * on 21 June and 21 December. Then it adds a 3 m wall along the south edge and
 * counts December again: the low winter sun leaves the bench in shadow all day.
 * Sheet A-1161 shows the plan beside a live block of the winter count.
 *
 * A clear day's geometry: not daylight in a room, not heat, and not a test
 * against a rule. A blank model gets a sample site first.
 *
 * Run: npm run example -- sun-hours
 */
import { building, defineScript, documents, units, type SunHoursResult } from "@permitzip/bim-script";

const { mm } = units;
// Clear of anything else in the model.
const X = 700_000, Y = 360_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const brief = (r: SunHoursResult) => ({ possible: Math.round(r.possibleHours * 10) / 10, places: r.places.map((p) => `${p.name}: ${p.hours.toFixed(1)} h`) });

export default defineScript({
  kind: "layout",
  // Anything in the model can cast a shadow.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Count the direct sun on a terrace in summer and winter, before and after a wall goes up." });
    if (!building.siteLocation(ctx).location) building.setSiteLocation(ctx, { location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, timeZoneOffsetHours: -5, label: "Sample site" } });
    const level = building.level(ctx, { name: "Sun sample", elevation: units.m(200) });
    const terrace = building.floor(ctx, { level, points: [at(0, 0), at(10_000, 0), at(10_000, 5000), at(0, 5000)], thickness: mm(150) });
    const places = [{ name: "Terrace", over: terrace }, { name: "Bench", at: at(5000, 1500), level, height: mm(450) }];
    const winter = { date: "2027-12-21", places, grid: mm(500) };

    ctx.report("June, open", brief(building.sunHours(ctx, { ...winter, date: "2027-06-21" })));
    ctx.report("December, open", brief(building.sunHours(ctx, winter)));
    building.wall(ctx, { level, from: at(-3000, -75), to: at(13_000, -75), thickness: mm(150), height: mm(3000) });
    ctx.report("December, with a 3 m wall to the south", brief(building.sunHours(ctx, winter)));

    const plan = documents.planView(ctx, { level, name: "Sun sample terrace", scale: 100, discipline: "architecture", crop: { from: at(-3500, -1500), to: at(13_500, 6000) } });
    const sheet = documents.sheet(ctx, { number: "A-1161", name: "TERRACE SUN", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: mm(112), y: mm(70) });
    documents.placeCalcBlock(ctx, sheet, "architecture.sun_hours", { x: mm(212), y: mm(20) }, {
      title: "TERRACE, 21 DECEMBER", options: { date: "2027-12-21", over: `Terrace = ${terrace}`, gridMm: 500, points: `Bench = ${X + 5000}, ${Y + 1500}, 450`, levelId: level },
    });
  },
});
