/**
 * Plate-and-frame heat exchanger sizing (AHRI 400 / ASHRAE HVAC Systems &
 * Equipment Ch. 44 / ASHRAE 90.1 §6.5.1.2): sizes both a 500-ton waterside
 * economizer (HX-1, 2.0 °F close approach, open cooling tower condenser water
 * vs closed chilled water) and a 1,200 MBH glycol snowmelt isolation heat
 * exchanger (HX-2, 30% propylene glycol vs 180 °F HHW), records the thermal
 * design basis in the Provenance Storybook, and places both live calculation
 * sheet blocks side-by-side onto sheet M-505 with verified non-overlapping
 * paper coordinates.
 *
 * Run: npm run example -- plate-heat-exchanger-sizing
 */
import { defineScript, documents, mechanical, units, type PlateHeatExchangerSpec } from "@permitzip/bim-script";

const economizerSpec: PlateHeatExchangerSpec = {
  application: "waterside_economizer",
  mark: "HX-1",
  basis: "500-ton waterside economizer per ASHRAE 90.1 §6.5.1.2 (2.0 degF approach, synthetic)",
  dutyTons: 500,
  hotFluid: "water",
  hotEnteringTemp: units.of("temperature", 56, "degF"),
  hotLeavingTemp: units.of("temperature", 44, "degF"),
  coldFluid: "water",
  coldEnteringTemp: units.of("temperature", 42, "degF"),
  coldLeavingTemp: units.of("temperature", 54, "degF"),
  hotFoulingRf: 0.0001,
  coldFoulingRf: 0.00025,
  surfaceMarginPct: 10,
  effectiveAreaPerPlateSf: 6.0,
};

const glycolIsolationSpec: PlateHeatExchangerSpec = {
  application: "hydronic_isolation",
  mark: "HX-2",
  basis: "1,200 MBH roof-loop snowmelt isolation HX with 30% propylene glycol (synthetic)",
  dutyMbh: 1200,
  hotFluid: "water",
  hotEnteringTemp: units.of("temperature", 180, "degF"),
  hotLeavingTemp: units.of("temperature", 150, "degF"),
  coldFluid: "propylene_glycol",
  coldGlycolPct: 30,
  coldEnteringTemp: units.of("temperature", 110, "degF"),
  coldLeavingTemp: units.of("temperature", 135, "degF"),
  surfaceMarginPct: 10,
  effectiveAreaPerPlateSf: 4.0,
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["mech.plate_heat_exchanger"] },
  parameters: {
    sheet: { type: "text", default: "M-505", label: "Sheet number" },
  },
  notes: {
    publicNote:
      "Size 500-ton waterside economizer (HX-1) and 1,200 MBH 30% propylene glycol isolation heat exchanger (HX-2) per AHRI 400 / ASHRAE Ch. 44 and place live calculation blocks on sheet M-505.",
  },
  run(ctx, params) {
    ctx.label("Create AHRI 400 plate heat exchanger sizing sheet");
    ctx.note({
      publicNote:
        "Evaluated HX-1 (500-ton waterside economizer, 2.0 degF approach) and HX-2 (1,200 MBH 30% propylene glycol isolation HX) per AHRI 400 / ASHRAE Ch. 44 and placed live calculation blocks on sheet M-505.",
    });

    const hx1Run = mechanical.plateHeatExchanger(ctx, economizerSpec);
    const hx2Run = mechanical.plateHeatExchanger(ctx, glycolIsolationSpec);
    if (!hx1Run.ok) throw new Error(`HX-1 calc failed: ${hx1Run.reason}`);
    if (!hx2Run.ok) throw new Error(`HX-2 calc failed: ${hx2Run.reason}`);

    ctx.decisions.record({
      subject: { kind: "model" },
      key: "plate_hx_thermal_basis",
      value: "AHRI 400 / ASHRAE 90.1 §6.5.1.2 (2.0 degF economizer approach, +10% surface margin, <= 25 ft head loss)",
      reasoning:
        "Selected single-pass counterflow chevron plate-and-frame heat exchangers with AHRI 400 fouling allowances (0.00025 open condenser, 0.00010 closed hydronic), ASHRAE Ch. 31 glycol property derating on HX-2, and auto-sized Sch 40 nozzles <= 15 fps.",
      publicNote: "Adopted AHRI 400 / ASHRAE Ch. 44 thermal and hydraulic sizing basis for HX-1 and HX-2.",
      decidedBy: "mechanical_engineer",
    });

    const sheetNumber = String(params.sheet || "M-505");
    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "PLATE HEAT EXCHANGER SIZING (AHRI 400)",
      discipline: "mechanical",
    });

    const hx1Block = mechanical.plateHeatExchangerBlock(economizerSpec);
    const hx2Block = mechanical.plateHeatExchangerBlock(glycolIsolationSpec);

    const hx1ItemId = documents.placeCalcBlock(ctx, sheet, hx1Block.template, { x: units.mm(25), y: units.mm(25) }, {
      title: "HX-1 — 500-TON WATERSIDE ECONOMIZER (2.0 DEGF APPROACH)",
      options: hx1Block.options,
    });
    const hx2ItemId = documents.placeCalcBlock(ctx, sheet, hx2Block.template, { x: units.mm(445), y: units.mm(25) }, {
      title: "HX-2 — 1,200 MBH GLYCOL ISOLATION HX (30% PROPYLENE GLYCOL)",
      options: hx2Block.options,
    });

    const layout = documents.inspectSheetLayout(ctx, sheet);
    ctx.report("Plate heat exchanger sizing", {
      sheetNumber,
      hx1ItemId,
      hx2ItemId,
      hx1Values: Object.fromEntries(hx1Run.run.values.map((v) => [v.key, v.value])),
      hx2Values: Object.fromEntries(hx2Run.run.values.map((v) => [v.key, v.value])),
      layout: {
        overlaps: layout.overlaps.length,
        outOfBounds: layout.outOfBounds.length,
        items: layout.items.length,
      },
    });
  },
});
