// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- road-corridor
 * Draws a stationed centreline with a curve and a height profile, lays a street along it, and puts its plan, a section
 * and live quantities on a sheet. The widths and falls are made up: use your own road standard's.
 */
import { civil, defineScript, documents, units, building, type RoadStripSpec } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", default: "C-122", label: "New sheet number" } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw a centreline, lay a street along it, and list its strips and quantities on a new sheet." });
    const level = building.level(ctx, { name: "Road study", elevation: m(140) });
    const alignment = civil.alignment(ctx, {
      name: "Mill Lane", level,
      points: [{ x: m(0), y: m(0) }, { x: m(60), y: m(0), radius: m(30) }, { x: m(60), y: m(50) }],
      profile: [{ station: m(0), elevation: m(0) }, { station: m(40), elevation: m(0.8) }, { station: m(100), elevation: m(0.2) }],
    });

    const asphalt = "civil.asphalt_paving", concrete = "civil.concrete_sidewalk";
    const lane: RoadStripSpec = { use: "lane", width: m(3.5), fall: 2, depth: mm(200), material: asphalt };
    const curb: RoadStripSpec = { use: "curb", width: mm(150), step: mm(125), depth: mm(400), material: concrete };
    const walk: RoadStripSpec = { use: "sidewalk", width: m(2), fall: -2, depth: mm(100), material: concrete };
    const road = civil.road(ctx, {
      alignment, name: "Mill Lane",
      left: [lane, curb, walk],
      // The cycle lane is on one side only, and no depth has been given for it yet.
      right: [lane, { use: "cycle_lane", width: m(1.8), fall: 2, material: asphalt }, curb, walk],
    });

    const report = civil.roadReport(ctx, { road, stations: [m(20)] });
    ctx.report("Mill Lane", {
      lengthM: report.lengthM?.toFixed(2),
      strips: report.strips.map((s) => `${s.name}: ${s.lengthM?.toFixed(2)} m, ${s.areaM2?.toFixed(1)} m², ${s.volumeM3?.toFixed(1) ?? "no"} m³`),
      levelsAt20m: report.sections[0]?.points.map((p) => `${(p.offsetMm / 1000).toFixed(2)} m: ${(p.elevationMm / 1000).toFixed(3)}`),
      problems: report.problems.map((p) => p.message),
    });

    const plan = documents.planView(ctx, { level, name: "Mill Lane plan", scale: 750, discipline: "civil", crop: { from: { x: m(-5), y: m(-12) }, to: { x: m(72), y: m(52) } } });
    const section = documents.sectionView(ctx, { name: "Mill Lane section", from: { x: m(20), y: m(8) }, to: { x: m(20), y: m(-10) }, scale: 125, depth: m(1), discipline: "civil", crop: { from: { x: m(0), y: m(139.5) }, to: { x: m(18), y: m(141.5) } } });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "MILL LANE", discipline: "civil", titleBlock: "ansi_b_mutinybim" });
    documents.place(ctx, sheet, plan, { x: mm(95), y: mm(70) });
    documents.place(ctx, sheet, section, { x: mm(100), y: mm(160) });
    // Live: moving the centreline or changing a strip redraws the table.
    documents.placeCalcBlock(ctx, sheet, "civil.road_quantities", { x: mm(182), y: mm(20) }, { subjectId: alignment, title: "MILL LANE QUANTITIES", options: { road, station: 20_000 } });
  },
});
