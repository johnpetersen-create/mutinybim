// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- pool
 * Lays out a freeform pool with a sloping floor, steps and a bench, finishes, a coping and a deck, and puts its plan, a
 * section and live quantities on a sheet. Every size here is made up. No pool code, structure or water system is checked.
 */
import { building, civil, defineScript, documents, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", default: "C-137", label: "New sheet number" } },
  run(ctx, params) {
    ctx.note({ publicNote: "Lay out a pool with its steps, finishes, coping and deck, and list its quantities on a new sheet." });
    const level = building.level(ctx, { name: "Pool terrace", elevation: ft(130) });
    const pool = civil.pool(ctx, {
      name: "Garden pool", level, waterBelow: inch(5),
      // The south-east corner is rounded, and the north side steps in.
      outline: [{ x: ft(0), y: ft(0) }, { x: ft(36), y: ft(0), radius: ft(6) }, { x: ft(36), y: ft(18) }, { x: ft(16), y: ft(18), radius: ft(4) }, { x: ft(12), y: ft(14), radius: ft(4) }, { x: ft(0), y: ft(14) }],
      floor: { from: { x: ft(0), y: ft(0) }, toward: { x: ft(1), y: ft(0) }, depths: [{ along: ft(0), depth: ft(3.5) }, { along: ft(12), depth: ft(4) }, { along: ft(26), depth: ft(7) }, { along: ft(36), depth: ft(7) }] },
      features: [
        { kind: "steps", name: "Entry steps", side: 5, from: ft(3), length: ft(8), treads: [{ run: inch(12), depth: inch(9) }, { run: inch(12), depth: inch(18) }, { run: inch(12), depth: inch(27) }], material: "architecture.ceramic_tile" },
        { kind: "bench", name: "Deep end bench", side: 2, from: ft(1), length: ft(8), treads: [{ run: inch(18), depth: inch(20) }], material: "architecture.ceramic_tile" },
      ],
      finish: { thickness: inch(0.5), floorMaterial: "architecture.ceramic_tile", wallMaterial: "architecture.ceramic_tile" },
      coping: { width: inch(12), thickness: inch(2), overhang: inch(1.5), material: "architecture.limestone" },
      deck: { thickness: inch(4), outline: [{ x: ft(-6), y: ft(-6) }, { x: ft(44), y: ft(-6) }, { x: ft(44), y: ft(26) }, { x: ft(-6), y: ft(26) }], material: "civil.concrete_sidewalk" },
    });

    const report = civil.poolReport(ctx, { pool });
    ctx.report("Garden pool", {
      water: `${report.waterAreaM2.toFixed(2)} m², ${report.waterVolumeM3.toFixed(2)} m³`,
      depthMm: [Math.round(report.shallowestMm), Math.round(report.deepestMm)],
      insideFacesM2: Number(report.interiorM2.total.toFixed(2)),
      parts: report.parts.map((p) => `${p.name}: ${p.areaM2.toFixed(2)} m²`),
      problems: report.problems.map((p) => p.message),
      notChecked: report.notChecked,
    });

    const plan = documents.planView(ctx, { level, name: "Garden pool plan", scale: 120, discipline: "civil", crop: { from: { x: ft(-8), y: ft(-8) }, to: { x: ft(46), y: ft(28) } } });
    const section = documents.sectionView(ctx, { name: "Garden pool section", from: { x: ft(-8), y: ft(5) }, to: { x: ft(46), y: ft(5) }, scale: 120, depth: ft(4), discipline: "civil", crop: { from: { x: ft(0), y: ft(121) }, to: { x: ft(54), y: ft(132) } } });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "GARDEN POOL", discipline: "civil", titleBlock: "ansi_b_mutinybim" });
    documents.place(ctx, sheet, plan, { x: mm(97), y: mm(66) });
    documents.place(ctx, sheet, section, { x: mm(97), y: mm(150) });
    // Live: changing the pool redraws the table.
    documents.placeCalcBlock(ctx, sheet, "civil.pool_quantities", { x: mm(182), y: mm(20) }, { subjectId: pool, title: "GARDEN POOL QUANTITIES" });
  },
});
