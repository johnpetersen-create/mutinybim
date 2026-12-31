// SPDX-License-Identifier: Apache-2.0
// FHWA HDS-5 highway culvert hydraulics (inlet control, outlet control,
// roadway overtopping/freeboard, and outlet velocity) + live sheet block.
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["civil.culvert_hydraulics"] },
  parameters: {},
  notes: {
    publicNote:
      "Evaluate circular RCP (inlet control), long CMP (outlet control), and twin concrete box culverts per FHWA HDS-5 and place live calculation blocks on sheet C-501.",
  },
  run(ctx) {
    ctx.label("FHWA HDS-5 culvert hydraulics analysis and live calc sheet");

    const rcpSpec = {
      shape: "circular" as const,
      barrels: 1,
      diameter: units.in(36),
      entranceType: "concrete_square_edge_headwall" as const,
      flowCfs: 35,
      length: units.ft(80),
      inletInvert: units.ft(100.0),
      outletInvert: units.ft(98.4),
      tailwaterDepth: units.ft(1.5),
      roadwayCrestElev: units.ft(106.0),
      maxHwToD: 1.2,
    };

    const boxSpec = {
      shape: "box" as const,
      barrels: 2,
      span: units.ft(6),
      rise: units.ft(4),
      entranceType: "box_wingwall_30_to_75" as const,
      flowCfs: 260,
      length: units.ft(100),
      inletInvert: units.ft(100.0),
      outletInvert: units.ft(98.5),
      tailwaterDepth: units.ft(2.0),
      roadwayCrestElev: units.ft(108.0),
      maxHwToD: 1.2,
    };

    const rcp = civil.culvertHydraulics(ctx, rcpSpec);
    const box = civil.culvertHydraulics(ctx, boxSpec);

    const sheet = documents.sheet(ctx, {
      number: "C-501",
      name: "CULVERT HYDRAULICS (FHWA HDS-5)",
      discipline: "civil",
    });

    const rcpBlock = civil.placeCulvertHydraulics(
      ctx,
      sheet,
      { x: units.mm(30), y: units.mm(45) },
      rcpSpec,
      { mark: "CULV-1 (36 in RCP)", textSize: units.mm(2.6) },
    );
    const boxBlock = civil.placeCulvertHydraulics(
      ctx,
      sheet,
      { x: units.mm(30), y: units.mm(265) },
      boxSpec,
      { mark: "CULV-2 (Twin 6x4 Box)", textSize: units.mm(2.6) },
    );

    ctx.report("Culvert hydraulics summary", {
      sheet,
      blocks: [rcpBlock, boxBlock],
      rcp: rcp.ok ? { values: rcp.run.values, issues: rcp.run.issues } : { ok: false, reason: rcp.reason },
      box: box.ok ? { values: box.run.values, issues: box.run.issues } : { ok: false, reason: box.reason },
    });
  },
});
