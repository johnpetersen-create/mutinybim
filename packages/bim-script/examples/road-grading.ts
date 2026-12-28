// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- road-grading
 * Lays a street over sloping ground, grades the ground to the underside of its layers with side slopes, and puts the
 * contours and the live cut and fill on a sheet. The ground, widths, falls and slopes are made up.
 */
import { building, civil, defineScript, documents, units } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", default: "C-132", label: "New sheet number" } },
  run(ctx, params) {
    ctx.note({ publicNote: "Lay a street over sloping ground, grade it in, and list its cut and fill on a new sheet." });
    const level = building.level(ctx, { name: "Grading study", elevation: m(200) });
    // The ground climbs to the north and east.
    const ground = civil.buildGradingSurface(ctx, {
      name: "Grading study ground", role: "existing", level, featureLineIds: [],
      spotPoints: ([[-20, -40, 198], [110, -40, 200.5], [110, 40, 203], [-20, 40, 200.5]] as const).map(([x, y, z]) => ({ x: m(x), y: m(y), elevation: m(z) })),
    });
    const alignment = civil.alignment(ctx, {
      name: "Bank Lane", level, points: [{ x: m(0), y: m(0) }, { x: m(90), y: m(0) }],
      profile: [{ station: m(0), elevation: m(0.4) }, { station: m(90), elevation: m(0.4) }],
    });
    const road = civil.road(ctx, {
      alignment, name: "Bank Lane",
      both: [
        { use: "lane", width: m(3), fall: 2, depth: mm(300), material: "civil.asphalt_paving" },
        { use: "shoulder", width: m(1), fall: 4, depth: mm(300), material: "civil.asphalt_paving" },
      ],
    });

    const slopes = { cut: 2, fill: 3, maxDistance: m(20) };
    const graded = civil.gradeRoad(ctx, { road, ground, name: "Bank Lane subgrade", slopes });
    const read = civil.roadGround(ctx, { road, ground, slopes });
    // The same volumes from the triangles of the two surfaces, which shares no code with the sections.
    const check = civil.earthwork(ctx, { existingId: ground, proposedId: graded });
    ctx.report("Cut and fill", {
      cutM3: read.cutM3?.toFixed(1), fillM3: read.fillM3?.toFixed(1), notCompared: read.notCompared.map((n) => n.message), surfaces: read.surfaces.map((s) => `${s.name}: ${s.fits ? "fits" : "out of date"}`),
      byTriangles: check.ok ? ["bank_cut_m3", "compacted_fill_m3"].map((key) => `${key}: ${Number(check.run.values.find((v) => v.key === key)?.value).toFixed(1)}`) : check.reason,
    });

    const plan = documents.planView(ctx, { level, name: "Bank Lane grading plan", scale: 500, discipline: "civil", crop: { from: { x: m(0), y: m(-18) }, to: { x: m(75), y: m(18) } } });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "BANK LANE GRADING", discipline: "civil", titleBlock: "ansi_b_mutinybim" });
    documents.place(ctx, sheet, plan, { x: mm(97), y: mm(60) });
    // Live: moving the street or changing the ground redraws the table.
    documents.placeCalcBlock(ctx, sheet, "civil.road_ground", { x: mm(182), y: mm(20) }, { subjectId: alignment, title: "BANK LANE CUT AND FILL", options: { ground, cutRun: slopes.cut, fillRun: slopes.fill, maxDistance: 20_000 } });
  },
});
