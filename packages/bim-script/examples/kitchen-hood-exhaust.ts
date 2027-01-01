// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- kitchen-hood-exhaust
 * Sizes a 12-ft Type I wall-mounted canopy medium-duty cookline hood (IMC 2021
 * §507 / NFPA 96 / ASHRAE Applications Ch. 34), checks grease duct
 * transport velocity (18x16 in. at 1,800 fpm >= 500 fpm IMC §506.3.4 floor),
 * balances 85% tempered makeup air, and places the live calculation block on
 * sheet M-510. Also checks a 14-ft single-island heavy-duty charbroiler hood
 * triggering the ASHRAE 90.1-2022 §6.5.7.1 > 5,000 cfm DCKV advisory.
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Commercial kitchen hood exhaust, grease duct velocity, and makeup air calculation on sheet M-510." },
  reads: { kinds: ["sheet"], calc: ["mech.kitchen_hood_exhaust"] },
  parameters: {},
  run(ctx) {
    const mainLine = {
      hoodName: "KH-1 Main Cookline",
      basis: "12-ft Type I wall canopy over griddles, fryers, and ranges; 18x16 welded steel grease duct; 85% tempered MUA",
      hoodType: "type_i_wall_canopy" as const,
      dutyCategory: "medium_duty" as const,
      hoodLength: units.ft(12),
      hoodDepth: units.ft(4.5),
      providedDuctWidth: units.in(18),
      providedDuctHeight: units.in(16),
      makeupAirPct: 85,
      kitchenSpaceTemp: units.of("temperature", 75, "degF"),
      muaSupplyTemp: units.of("temperature", 65, "degF"),
      outdoorWinterDb: units.of("temperature", 15, "degF"),
      outdoorSummerDb: units.of("temperature", 95, "degF"),
    };

    const mainRes = mechanical.kitchenHoodExhaust(ctx, mainLine);
    if (!mainRes.ok) throw new Error(mainRes.reason);
    ctx.report("KH-1 Main Cookline", Object.fromEntries(mainRes.run.values.map((v) => [v.key, v.value])));

    const charbroilerRes = mechanical.kitchenHoodExhaust(ctx, {
      hoodName: "KH-2 Island Charbroiler",
      basis: "14-ft Type I single-island heavy-duty charbroiler hood with 1,000 cfm dining transfer air",
      hoodType: "type_i_single_island",
      dutyCategory: "heavy_duty",
      hoodLength: units.ft(14),
      hoodDepth: units.ft(6),
      providedDuctWidth: units.in(28),
      providedDuctHeight: units.in(24),
      makeupAirPct: 85,
      transferAirCfm: 1000,
      kitchenSpaceTemp: 75,
      muaSupplyTemp: 65,
      outdoorWinterDb: 10,
    });
    if (!charbroilerRes.ok) throw new Error(charbroilerRes.reason);
    ctx.report("KH-2 Island Charbroiler (ASHRAE 90.1 DCKV)", {
      ...Object.fromEntries(charbroilerRes.run.values.map((v) => [v.key, v.value])),
      issues: charbroilerRes.run.issues.map((i) => i.message),
    });

    const sheet = documents.sheet(ctx, { number: "M-510", name: "Kitchen Hood Exhaust & Makeup Air" });
    const block = mechanical.kitchenHoodBlock({ ...mainLine, mark: "KH-1" });
    const blockId = documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      { options: block.options },
    );
    ctx.report("Sheet M-510 block", { sheet, blockId, template: block.template });
    ctx.label("Kitchen hood exhaust calculation on sheet M-510");
  },
});
