// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- prv-water-hammer-study
 * Evaluates a commercial office domestic water PRV station (110 psi street main
 * reduced to 60 psi, parallel 1/3 + 2/3 staging, PDI-WH 201 Size B arrester)
 * alongside a 210 psi hillside high-pressure check requiring two-stage reduction,
 * and places both live calculation blocks on plumbing sheet P-508.
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["plumbing.prv_water_hammer"] },
  parameters: {
    sheet: { type: "text", label: "Sheet number for the PRV & water hammer study", default: "P-508", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Size the commercial domestic water PRV station (parallel 1/3 + 2/3 bank) and PDI-WH 201 water hammer arrester per ASPE Vol. 2 and IPC §604.8/§604.9, verify cavitation safety on a high-pressure hillside service, and place both live blocks on sheet P-508.",
    });

    const officeSpec = {
      stationLabel: "PRV-1 Commercial Office Main",
      basis: "IPC 2021 §604.8/§604.9/§607.3 & ASPE Vol. 2",
      inletStatic: units.of("pressure", 110, "psi"),
      inletResidual: units.of("pressure", 95, "psi"),
      outletSetpoint: units.of("pressure", 60, "psi"),
      peakFlow: units.of("flow_liquid", 45, "gpm"),
      lowFlow: units.of("flow_liquid", 4.5, "gpm"),
      waterTemp: units.of("temperature", 60, "degF"),
      pipeMaterial: "copper_l" as const,
      branchDiameter: units.in(2),
      fixtureUnitsWsfu: 28,
      branchLength: units.ft(20),
      arresterProvided: true,
      arresterDistance: units.ft(12),
    };

    const hillsideSpec = {
      stationLabel: "PRV-2 Hillside Two-Stage Service",
      basis: "Two-stage series PRV check for 210 psi street main",
      inletStatic: units.of("pressure", 210, "psi"),
      inletResidual: units.of("pressure", 190, "psi"),
      outletSetpoint: units.of("pressure", 55, "psi"),
      peakFlow: units.of("flow_liquid", 25, "gpm"),
      lowFlow: units.of("flow_liquid", 5, "gpm"),
      waterTemp: units.of("temperature", 60, "degF"),
      pipeMaterial: "copper_k" as const,
      branchDiameter: units.in(1.5),
      fixtureUnitsWsfu: 18,
      twoStageProvided: true,
      arresterProvided: true,
      arresterDistance: units.ft(10),
    };

    const officeRes = plumbing.prvWaterHammer(ctx, officeSpec);
    if (!officeRes.ok) throw new Error(officeRes.reason);
    const hillsideRes = plumbing.prvWaterHammer(ctx, hillsideSpec);
    if (!hillsideRes.ok) throw new Error(hillsideRes.reason);

    const pick = (values: readonly { readonly key: string; readonly value: unknown }[]) =>
      Object.fromEntries(values.map((v) => [v.key, v.value]));

    ctx.report("PRV-1 Commercial Office", pick(officeRes.run.values));
    ctx.report("PRV-2 Hillside Two-Stage", pick(hillsideRes.run.values));

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "PRV STATION & WATER HAMMER",
      discipline: "plumbing",
    });

    const officeBlock = plumbing.prvWaterHammerBlock({ ...officeSpec, mark: "PRV-1" });
    const hillsideBlock = plumbing.prvWaterHammerBlock({ ...hillsideSpec, mark: "PRV-2" });

    documents.placeCalcBlock(
      ctx,
      sheet,
      officeBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      { title: "PRV-1 COMMERCIAL OFFICE MAIN (PARALLEL 1/3 + 2/3)", options: officeBlock.options },
    );
    documents.placeCalcBlock(
      ctx,
      sheet,
      hillsideBlock.template,
      { x: units.mm(420), y: units.mm(25) },
      { title: "PRV-2 HILLSIDE HIGH-PRESSURE SERVICE (TWO-STAGE)", options: hillsideBlock.options },
    );

    const layout = documents.inspectSheetLayout(ctx, sheet);
    ctx.report("Sheet layout", {
      sheetNumber: params.sheet,
      items: layout.items.length,
      overlaps: layout.overlaps.length,
      outOfBounds: layout.outOfBounds.length,
    });
    ctx.label(`PRV station and water hammer sizing on ${params.sheet}`);
  },
});
