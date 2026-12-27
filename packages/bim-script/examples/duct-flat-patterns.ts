// SPDX-License-Identifier: Apache-2.0
/**
 * Duct flat patterns for a sheet metal shop: a 24x12 supply duct that drops to
 * 16x12, split into joints and laid flat, with the cut list on a sheet and a
 * ZIP holding a true-size DXF for each piece mark.
 *
 * The gauge, joint length, seam and connector sizes below are made up. Use your
 * shop's own. Nothing is assumed when one is left out: the list is refused.
 *
 * The DXFs are flat shapes, with layers CUT, BEND and MARK. The shop's own
 * machine software nests them and makes the cutting code. MAJ files (Autodesk
 * Fabrication) are a proprietary format and aren't written.
 *
 * Run it: `npm run example -- duct-flat-patterns`.
 */
import { building, defineScript, documents, mechanical, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "service_catalog", "sheet", "view", "title_block"] },
  parameters: {
    joint_length: { type: "quantity", kind: "length", unit: "in", label: "Finished joint length", default: units.in(56), min: units.in(12), max: units.in(120) },
  },
  run(ctx, { joint_length }) {
    const { ft, in: inch } = units;
    ctx.note({ publicNote: "Synthetic duct. The gauge, seam and connector sizes are for illustration. Use the shop's own standard." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. The duct: 20 ft of 24x12, 12 ft of 16x12, and a tap near the start.
    const run = { level, domain: "duct", system: { id: "flat-sa", kind: "supply_air", name: "Supply to be laid flat" }, insulation: null } as const;
    const at = (x: number, y = 0) => ({ x: ft(1500 + x), y: ft(700 + y) });
    const big = routes.along(ctx, { ...run, id: "flat-a", size: routes.rect(inch(24), inch(12)), height: ft(10), points: [at(0), at(20)] });
    routes.along(ctx, { ...run, id: "flat-b", size: routes.rect(inch(16), inch(12)), from: routes.atRunEnd(big.segment(1), "end"), points: [at(20), at(32)] });
    routes.branch(ctx, { ...run, id: "flat-t", trunk: big.segment(1), size: routes.rect(inch(10), inch(6)), points: [at(7), at(7, 6)] });

    // 2. Everything on the system goes on the list, so anything without a blank is named.
    const elements = [...ctx.model.ofKind("run_segment"), ...ctx.model.ofKind("run_fitting")].filter((e) => e.systemId === "flat-sa").map((e) => e.id);
    const { id, report } = mechanical.saveDuctCutList(ctx, "Supply SA-1", {
      elements,
      marks: "SA1",
      sheet: { gauge: "24 ga G90", thickness: inch(0.0276), density: units.of("density", 490, "lb/ft3") },
      jointLength: joint_length,
      seam: { name: "Pittsburgh", pocket: inch(1), flange: inch(0.25) },
      connector: { name: "Shop-formed flange", allowance: inch(1.375), cornerNotch: inch(0.5) },
    });
    ctx.report("Cut list", report.rows.map((r) => ({
      mark: r.mark, qty: r.qty, piece: r.piece, size: r.size, gauge: r.gauge,
      lengthIn: Number(units.in_(r.length, "in").toFixed(3)),
      blankIn: `${units.in_(r.blankWidth, "in").toFixed(3)} x ${units.in_(r.blankLength, "in").toFixed(3)}`,
      areaFt2: Number(units.in_(r.area, "ft2").toFixed(2)),
      weightLb: Number(units.in_(r.weight, "lb").toFixed(2)),
    })));
    ctx.report("Totals", { blanks: report.totals.blanks, sheetFt2: Number(units.in_(report.totals.area, "ft2").toFixed(1)), weightLb: Number(units.in_(report.totals.weight, "lb").toFixed(1)) });
    ctx.report("No blank", report.notLaidOut);
    ctx.report("How it is measured", report.basis);

    // 3. The same list on a sheet. It is worked out from the duct each time it is drawn.
    const viewId = ctx.id("view");
    ctx.edit({ type: "create_view", viewId, name: "Supply SA-1 duct cut list", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: "mechanical.duct_cut_list", hints: { roots: [id] } } } });
    const sheet = documents.sheet(ctx, { number: "M-701", name: "DUCT CUT LIST AND FLAT PATTERNS", discipline: "mechanical" });
    documents.place(ctx, sheet, viewId, { x: units.mm(407), y: units.mm(305) });

    // 4. The files for the shop.
    mechanical.exportDuctBlanks(ctx, { saved: "Supply SA-1", unit: "in" });
    ctx.label(`Supply SA-1: ${report.totals.blanks} blanks under ${report.rows.length} marks, ${report.notLaidOut.length} without a blank`);
  },
});
