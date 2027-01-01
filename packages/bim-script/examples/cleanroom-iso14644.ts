// SPDX-License-Identifier: Apache-2.0
/**
 * Cleanroom ISO 14644-1 air changes (ACH), HEPA/ULPA FFU ceiling coverage,
 * door-crack cascade pressurization exfiltration, makeup air balance, and
 * ISO 14644-3 100:1 particle recovery time on sheet M-511.
 *
 * Run it: `npm run example -- cleanroom-iso14644`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["mech.cleanroom_iso14644"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new mechanical sheet", default: "M-511", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Cleanroom ISO 14644-1 ACH, HEPA FFU coverage, and cascade pressurization on sheet M-511");
    ctx.note({
      publicNote:
        "Evaluated ISO 14644-1 / IEST-RP-CC012 / ASHRAE Ch. 19 cleanroom ACH, HEPA FFU ceiling coverage, door-crack pressurization exfiltration (C_d = 0.65), makeup air balance, and 100:1 recovery time for synthetic ISO 7 compounding and ISO 5 lithography suites, and placed live calculation blocks on sheet M-511.",
    });

    const iso7Spec = {
      roomName: "ISO 7 Compounding Suite",
      basis: "ISO 14644-1 Class 7 compounding suite (60 ACH, 0.05 in. w.g. cascade differential, 2 doors, 500 cfm BSC exhaust)",
      isoClass: 7 as const,
      floorArea: units.of("area", 1200, "ft2"),
      ceilingHeight: units.ft(10),
      processExhaust: units.of("flow_air", 500, "cfm"),
      occupants: 4,
      oaPerPerson: units.of("flow_air", 20, "cfm"),
      targetPressureDiff: units.of("pressure", 0.05, "in_wc"),
      doorCount: 2,
      doorCrackWidth: units.in(0.125),
      filterFaceVelocity: units.of("velocity", 90, "ft/min"),
      ffuModuleArea: units.of("area", 8.0, "ft2"),
    };

    const iso7 = mechanical.cleanroomIso14644(ctx, iso7Spec);
    if (!iso7.ok) throw new Error(iso7.reason);

    const iso5 = mechanical.cleanroomIso14644(ctx, {
      roomName: "ISO 5 Lithography Bay",
      basis: "ISO 14644-1 Class 5 unidirectional lithography bay (300 ACH, 60% ULPA ceiling coverage, 0.06 in. w.g.)",
      isoClass: 5,
      floorArea: 800,
      ceilingHeight: 10,
      processExhaust: 1200,
      occupants: 2,
      targetPressureDiff: 0.06,
      doorCount: 1,
    });
    if (!iso5.ok) throw new Error(iso5.reason);

    const byKey = (values: readonly { key: string; value: number | string | boolean | null }[]) =>
      Object.fromEntries(values.map((v) => [v.key, v.value]));

    ctx.report("ISO 7 Compounding Suite", byKey(iso7.run.values));
    ctx.report("ISO 5 Lithography Bay", byKey(iso5.run.values));

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "CLEANROOM ISO 14644 PRESSURIZATION",
      discipline: "mechanical",
    });

    const block = mechanical.cleanroomIso14644Block({
      mark: "CR-701",
      ...iso7Spec,
    });
    documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      {
        title: "ISO 7 COMPOUNDING SUITE — CLEANROOM ACH, HEPA FFU & PRESSURIZATION",
        options: block.options,
      },
    );
  },
});
