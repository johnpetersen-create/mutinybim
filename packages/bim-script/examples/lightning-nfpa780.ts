/**
 * NFPA 780-2023 Annex L Lightning Risk Assessment & Chapter 4 LPS Sizing.
 *
 * Evaluates equivalent collection area Ae, annual strike frequency Nd,
 * tolerable frequency Nc, risk ratio Nd/Nc, Chapter 4 protection class
 * (Class I <= 75 ft vs Class II > 75 ft), rolling-sphere radius and sag,
 * air terminal spacing, perimeter down-conductor count, main conductor size,
 * and SPD/bonding advisories. Places a live calculation sheet block on E-707.
 *
 * Run it: `npm run example -- lightning-nfpa780`.
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["electrical.lightning_nfpa780"] },
  parameters: {},
  notes: { publicNote: "Evaluated NFPA 780-2023 Annex L lightning risk assessment & Chapter 4 Class I LPS sizing and placed live calculation block on sheet E-707." },
  run(ctx) {
    ctx.note({
      publicNote:
        "Evaluated NFPA 780-2023 Annex L lightning protection risk assessment (Ae, Nd, Nc) and Chapter 4 Class I LPS sizing for a synthetic healthcare pavilion, placing the live calculation sheet block on E-707.",
    });

    const spec = {
      structureName: "Central Florida Healthcare Pavilion",
      basis: "Synthetic NFPA 780-2023 Annex L + Ch. 4 Class I LPS example (Ng = 12 flashes/km2/yr)",
      length: units.ft(200),
      width: units.ft(120),
      height: units.ft(40),
      flashDensityNg: 12.0,
      locationClass: "isolated" as const,
      constructionClass: "reinforced_concrete" as const,
      contentsClass: "high_value_combustible" as const,
      occupancyClass: "difficult_to_evacuate" as const,
      consequenceClass: "continuity_required" as const,
      lpsProvided: true,
      systemClass: "class_i" as const,
      conductorMaterial: "copper" as const,
      conductorSizeCmil: 65300,
      downConductorsProvided: 8,
      airTerminalHeight: units.in(12),
      perimeterTerminalSpacing: units.ft(20),
      midRoofTerminalSpacing: units.ft(45),
      edgeSetback: units.ft(1.5),
      spdProvided: true,
      potentialEqualizationBonded: true,
    };

    const assessment = electrical.lightningNfpa780(ctx, spec);
    if (!assessment.ok) throw new Error(assessment.reason);
    const values = Object.fromEntries(assessment.run.values.map((v) => [v.key, v.value]));
    ctx.report("NFPA 780-2023 Lightning Risk Assessment", values);

    const sheet = documents.sheet(ctx, {
      number: "E-707",
      name: "Lightning Protection Risk Assessment (NFPA 780)",
      discipline: "electrical",
    });
    const block = electrical.lightningNfpa780Block({ ...spec, mark: "PAVILION-1" });
    const blockId = documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      { options: block.options },
    );

    ctx.report("Sheet E-707 Block", { sheet, blockId, template: block.template });
    ctx.label("Place NFPA 780-2023 lightning protection risk assessment block on E-707");
  },
});
