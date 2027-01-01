// SPDX-License-Identifier: Apache-2.0
/**
 * ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE Laboratory Design Guide / IMC §510
 * laboratory fume hood exhaust, VAV sash diversity, room negative
 * pressurization makeup air offset, hazardous exhaust header duct velocity,
 * rooftop exhaust stack exit velocity & Briggs momentum plume rise via
 * `mechanical.labFumeHoodExhaust` and `mechanical.labFumeHoodExhaustBlock`.
 *
 * Places two side-by-side live calculation blocks on mechanical sheet `M-505`:
 * 1. `LAB-1` — Research Chemistry VAV Lab (6 x 6 ft high-performance low-flow
 *    hoods @ 80 fpm, 0.75 sash diversity, -10% negative offset, 12 ft stack).
 * 2. `LAB-2` — High-Plume Dilution Stack Lab (4 x 6 ft standard VAV hoods @
 *    100 fpm, 0.80 diversity, -15% containment offset, 2,000 cfm rooftop bypass
 *    dilution fan maintaining >= 3,000 fpm exit velocity at unoccupied turndown).
 *
 * Run it: `npm run example -- lab-fume-hood-exhaust`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["mech.lab_fume_hood_exhaust"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "M-505", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Laboratory fume hood exhaust & rooftop stack plume blocks on sheet M-505");
    ctx.note({
      publicNote:
        "Size ANSI/ASSP Z9.5 / NFPA 45 / IMC §510 chemical fume hood exhaust, VAV sash diversity, negative room pressurization makeup air, and rooftop exhaust stack plume rise for LAB-1 (Research Chemistry VAV) and LAB-2 (High-Plume Dilution Stack), and place both live calculation blocks side-by-side on mechanical sheet M-505.",
    });

    const labOneSpec = {
      mark: "LAB-1",
      labName: "Research Chemistry VAV Lab",
      basis: "ANSI/ASSP Z9.5-2022, NFPA 45, ASHRAE Lab Design Guide (2nd Ed.), IMC §510",
      hoodGroups: [
        {
          label: "6 ft High-Performance VAV Hoods",
          hoodType: "high_performance_low_flow" as const,
          hoodCount: 6,
          nominalWidthFt: 6,
          designSashHeightIn: 18,
          minSashHeightIn: 2,
          faceVelocityFpm: 80,
        },
      ],
      diversityFactor: 0.75,
      auxGeneralExhaustCfm: 0,
      labAreaSf: 2400,
      ceilingHeightFt: 10,
      minOccupiedAch: 6,
      minUnoccupiedAch: 4,
      roomPressureMode: "negative_standard" as const,
      minMakeupOffsetCfm: 100,
      headerDuctDiameterIn: 18,
      stackHeightAboveRoofFt: 12,
      stackDiameterIn: 12.5,
      bypassDilutionAirCfm: 0,
      designWindMph: 10,
      fanTotalStaticPressureInWc: 4.0,
      fanEfficiency: 0.65,
      heatingDeltaTF: 55,
      coolingDeltaTF: 20,
    };

    const labTwoSpec = {
      mark: "LAB-2",
      labName: "Synthetic Organic Lab — High-Plume Dilution Stack",
      basis: "Containment negative offset (-15%) with 2,000 cfm rooftop high-plume bypass dilution fan",
      hoodGroups: [
        {
          label: "6 ft Standard VAV Hoods",
          hoodType: "standard_vav" as const,
          hoodCount: 4,
          nominalWidthFt: 6,
          designSashHeightIn: 18,
          minSashHeightIn: 2,
          faceVelocityFpm: 100,
        },
      ],
      diversityFactor: 0.8,
      auxGeneralExhaustCfm: 300,
      labAreaSf: 2000,
      ceilingHeightFt: 10,
      minOccupiedAch: 6,
      minUnoccupiedAch: 4,
      roomPressureMode: "negative_containment" as const,
      headerDuctDiameterIn: 18,
      stackHeightAboveRoofFt: 12,
      stackDiameterIn: 14,
      bypassDilutionAirCfm: 2000,
      designWindMph: 10,
      fanTotalStaticPressureInWc: 4.5,
      fanEfficiency: 0.68,
      heatingDeltaTF: 55,
      coolingDeltaTF: 20,
    };

    const resOne = mechanical.labFumeHoodExhaust(ctx, labOneSpec);
    const resTwo = mechanical.labFumeHoodExhaust(ctx, labTwoSpec);

    const pick = (res: typeof resOne) =>
      res.ok ? Object.fromEntries(res.run.values.map((v) => [v.key, v.value])) : { error: res.reason };

    ctx.report("Lab fume hood exhaust summary", {
      lab_one_research_vav: pick(resOne),
      lab_two_high_plume_dilution: pick(resTwo),
    });

    const blockOne = mechanical.labFumeHoodExhaustBlock(labOneSpec);
    const blockTwo = mechanical.labFumeHoodExhaustBlock(labTwoSpec);

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "LAB FUME HOOD EXHAUST & STACK PLUME",
      discipline: "mechanical",
    });

    // Side-by-side layout on ANSI D sheet (914 x 610 mm) with clean non-overlapping margins.
    documents.placeCalcBlock(
      ctx,
      sheet,
      blockOne.template,
      { x: units.mm(20), y: units.mm(20) },
      { title: blockOne.title, options: blockOne.options, graphics: { maxWidthMm: 375 } },
    );
    documents.placeCalcBlock(
      ctx,
      sheet,
      blockTwo.template,
      { x: units.mm(410), y: units.mm(20) },
      { title: blockTwo.title, options: blockTwo.options, graphics: { maxWidthMm: 375 } },
    );
  },
});
