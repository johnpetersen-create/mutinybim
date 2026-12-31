// SPDX-License-Identifier: Apache-2.0
/**
 * Does a flat planting bed sit on the ground, float over it or run off the survey?
 *
 * Ground cover is drawn flat. `civil.areaGround` cuts the bed by the surface's own triangles and gives the ground under
 * it in plan and on the slope, the part with no ground, and how far the bed is above or below. It moves nothing.
 *
 * Run it: `npm run example -- area-ground`.
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

const m = (v: number) => units.mm(v * 1000);

/** One plane 8 m by 6 m that rises 3 in 4 toward the east, so each square metre in plan is 1.25 on the slope. LandXML is N, E, Z. */
const SURFACE = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
<Surface name="Bank"><Definition surfType="TIN"><Pnts>
<P id="1">0 0 0</P><P id="2">0 8 6</P><P id="3">6 8 6</P><P id="4">6 0 0</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Site", elevation: units.mm(0) });
    ctx.edit({ type: "civil.import_landxml_surfaces", landXml: SURFACE, roles: { Bank: "existing" } });
    const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x = 0, y = 0]) => ({ x: m(x), y: m(y) }));

    const inside = civil.groundcover(ctx, { points: rect(1, 1, 5, 5), level, depth: units.mm(150), top: m(3), species: "Bank bed" });
    const past = civil.groundcover(ctx, { points: rect(6, 1, 10, 5), level, depth: units.mm(150), top: m(6), species: "Bed past the survey" });

    for (const [name, area] of [["Bank bed", inside], ["Bed past the survey", past]] as const) {
      const { status, planMm2, ground, missing, top, underside } = civil.areaGround(ctx, { area, surface: "gs-bank" });
      ctx.report(name, { status, planMm2, groundPlanMm2: ground.planMm2, groundSlopeMm2: ground.slopeMm2, missingMm2: missing.planMm2, top, underside });
    }
    ctx.label("Compare two flat beds with sloping ground");
  },
});
