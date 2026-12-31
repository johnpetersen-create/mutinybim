/**
 * Multi-stage hydraulic weir, orifice, and outlet spillway rating curve on a
 * live sheet (USBR Design of Small Dams / FHWA HDS-4 / HEC-22).
 *
 * Evaluates a 2-stage detention riser (12-in circular low-flow orifice + 8-ft
 * Francis sharp-crested rectangular weir with 2 end contractions) under a
 * 45 cfs design storm (PASS), contrasts a submerged broad-crested emergency
 * spillway under Villemonte tailwater reduction (FAIL), and places the live
 * rating curve calculation sheet block on sheet C-508.
 *
 * Run: npm run example -- civil-weir-orifice-spillway
 */
import { civil, defineScript, documents, units, type CivilWeirOrificeSpillwaySpec } from "@permitzip/bim-script";

const riserSpec: CivilWeirOrificeSpillwaySpec = {
  structureName: "North Detention Basin Riser",
  basis: "Synthetic 100-yr 24-hr design storm check (45 cfs peak inflow, 1.0 ft min freeboard)",
  designInflowCfs: 45,
  topOfDamEl: units.ft(106),
  minFreeboard: units.ft(1),
  ratingSteps: 8,
  stages: [
    {
      id: "low-orifice",
      label: "12-in Low-Flow Orifice",
      type: "orifice_circular",
      invertEl: units.ft(100),
      diameter: units.in(12),
      cd: 0.6,
    },
    {
      id: "main-weir",
      label: "8-ft Sharp-Crested Riser Weir",
      type: "sharp_crested_rect",
      invertEl: units.ft(103),
      crestLength: units.ft(8),
      cw: 3.33,
      nContractions: 2,
    },
  ],
};

const submergedSpillwaySpec: CivilWeirOrificeSpillwaySpec = {
  structureName: "Submerged Broad-Crested Emergency Spillway",
  basis: "Synthetic tailwater sensitivity check (120 cfs inflow, TW EL 102.5 ft)",
  designInflowCfs: 120,
  topOfDamEl: units.ft(104),
  minFreeboard: units.ft(1),
  tailwaterEl: units.ft(102.5),
  ratingSteps: 8,
  stages: [
    {
      id: "emergency-weir",
      label: "10-ft Broad-Crested Spillway",
      type: "broad_crested",
      invertEl: units.ft(100),
      crestLength: units.ft(10),
      cw: 2.85,
    },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["civil.weir_orifice_spillway"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new civil spillway sheet", default: "C-508", maxLength: 20 },
  },
  notes: {
    publicNote:
      "Evaluate multi-stage detention riser and submerged broad-crested spillway rating curves (USBR / FHWA HDS-4) and place the live calculation block on sheet C-508.",
  },
  run(ctx, { sheet: sheetNumber }) {
    ctx.label("Create civil outlet spillway rating curve sheet C-508");
    ctx.note({
      publicNote:
        "Computed USBR / FHWA HDS-4 multi-stage outlet spillway rating curve for the North Detention Basin Riser (45 cfs inflow, PASS) and placed live calculation sheet block on C-508.",
    });

    const riser = civil.weirOrificeSpillway(ctx, riserSpec);
    const submerged = civil.weirOrificeSpillway(ctx, submergedSpillwaySpec);

    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "OUTLET SPILLWAY RATING CURVE (LIVE)",
      discipline: "civil",
    });

    const block = civil.weirOrificeSpillwayBlock({ ...riserSpec, mark: "OS-1" });
    const placed = documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      { options: block.options },
    );

    ctx.report("Spillway rating summary", {
      sheet,
      block: placed,
      riserOk: riser.ok,
      riserValues: riser.ok
        ? Object.fromEntries(riser.run.values.map((v) => [v.key, v.value]))
        : riser.reason,
      submergedOk: submerged.ok,
      submergedValues: submerged.ok
        ? Object.fromEntries(submerged.run.values.map((v) => [v.key, v.value]))
        : submerged.reason,
    });
  },
});
