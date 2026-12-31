/**
 * FHWA GEC-10 / GEC-12 & AASHTO LRFD drilled shaft and driven pile axial
 * capacity check: evaluates a 36-in x 45-ft bridge pier drilled shaft through
 * stiff clay into dense sand and a 3x3 driven precast concrete pile group,
 * then places a live `civil.deep_foundation_pile` calculation block onto
 * sheet C-507.
 *
 * Run: npm run example -- deep-foundation-pile
 */
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["civil.deep_foundation_pile"] },
  parameters: {
    sheetNumber: { type: "text", label: "Sheet number", default: "C-507", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("FHWA GEC-10/12 drilled shaft & driven pile group axial capacity on C-507");
    ctx.note({
      publicNote:
        "Documented FHWA GEC-10/12 & AASHTO LRFD drilled shaft (DS-1) and driven pile group (PG-1) axial capacity calculation on sheet C-507.",
    });

    const shaftSpec = {
      foundationName: "DS-1 Bridge Pier Drilled Shaft",
      basis: "FHWA GEC-10 §13.3 & AASHTO LRFD Table 10.5.5.2.4-1 (synthetic boring B-1)",
      foundationType: "drilled_shaft" as const,
      diameterOrWidth: units.in(36),
      embedment: units.ft(45),
      groundwaterDepth: units.ft(15),
      designMethod: "LRFD" as const,
      factoredCompressionKips: 360,
      factoredUpliftKips: 120,
      layers: [
        { name: "Stiff Clay", thickness: units.ft(25), soilType: "clay" as const, gammaPcf: 120, suPsf: 2000 },
        { name: "Dense Sand", thickness: units.ft(30), soilType: "sand" as const, gammaPcf: 125, phiDeg: 36, n60: 35 },
      ],
    };

    const shaftRun = civil.deepFoundationPile(ctx, shaftSpec);
    if (!shaftRun.ok) throw new Error(shaftRun.reason);

    const groupRun = civil.deepFoundationPile(ctx, {
      foundationName: "PG-1 3x3 Precast Concrete Driven Pile Group",
      basis: "FHWA GEC-12 & AASHTO LRFD §10.7.3.9 Converse-Labarre / block check",
      foundationType: "driven_concrete_square",
      diameterOrWidth: units.in(14),
      embedment: units.ft(50),
      groundwaterDepth: units.ft(10),
      designMethod: "LRFD",
      factoredCompressionKips: 600,
      group: { rows: 3, cols: 3, spacingDiameters: 3 },
      layers: [
        { name: "Medium Clay", thickness: units.ft(20), soilType: "clay", gammaPcf: 115, suPsf: 1200 },
        { name: "Medium-Dense Sand", thickness: units.ft(40), soilType: "sand", gammaPcf: 122, phiDeg: 34, n60: 25 },
      ],
    });
    if (!groupRun.ok) throw new Error(groupRun.reason);

    const sheet = documents.sheet(ctx, {
      number: params.sheetNumber,
      name: "Deep Foundation Axial Capacity",
      discipline: "civil",
      group: "Civil",
    });

    const shaftBlock = civil.deepFoundationPileBlock({ ...shaftSpec, mark: "DS-1" });
    const blockId = documents.placeCalcBlock(
      ctx,
      sheet,
      shaftBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      { options: shaftBlock.options, textSize: units.mm(2.2) },
    );

    const toMap = (run: typeof shaftRun.run) =>
      Object.fromEntries(run.values.map((v) => [v.key, v.value]));

    ctx.report("Drilled shaft DS-1", toMap(shaftRun.run));
    ctx.report("Driven pile group PG-1", toMap(groupRun.run));
    ctx.report("Placed calculation sheet", { sheet: params.sheetNumber, blockId, template: shaftBlock.template });
  },
});
