// SPDX-License-Identifier: Apache-2.0
/**
 * NFPA 92-2024 & IBC 2021 §909.20 stairwell smoke-control pressurization,
 * winter/summer stack effect, door opening force (Eq. 4.4.2.2), and barometric
 * relief damper sizing via `mechanical.stairwellPressurization`, plus a live
 * calculation sheet block on sheet M-512.
 *
 * Compares an 8-story sprinklered office stairwell (passes with single-point
 * injection) against a 20-story high-rise stairwell in 0 °F winter conditions
 * (fails single-point injection due to stack overpressurization > 30 lbf door
 * opening force, then passes when upgraded to balanced multiple-point injection).
 *
 * Run it: `npm run example -- stairwell-pressurization-nfpa92`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["mech.stairwell_pressurization_nfpa92"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new mechanical sheet", default: "M-512", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("NFPA 92 stairwell pressurization calculation on sheet " + params.sheet);
    ctx.note({
      publicNote:
        "Evaluated NFPA 92-2024 and IBC 2021 §909.20 stairwell pressurization airflow, stack-effect pressure gradient, door opening force, and barometric relief sizing for Stair A (8-story office) and Stair B (20-story high-rise) and placed live calculation blocks on sheet " +
        params.sheet +
        ".",
    });

    const officeSpec = {
      stairName: "Stair A (8-Story Office)",
      basis: "NFPA 92-2024 / IBC 2021 §909.20 winter design (15 °F outdoor, 70 °F indoor, sprinklered)",
      stories: 8,
      floorToFloor: units.ft(12),
      sprinklered: true,
      pressureBasis: "ibc_stair" as const,
      stairDoorsPerFloor: 1,
      doorWidth: units.in(36),
      doorHeight: units.in(84),
      doorCloserForceLbf: 12,
      doorHandleSetback: units.in(3),
      crackGap: units.in(0.125),
      wallLeakageClass: "average" as const,
      stairWallPerimeter: units.ft(44),
      openDoorsCount: 1,
      outdoorTemp: units.of("temperature", 15, "degF"),
      indoorTemp: units.of("temperature", 70, "degF"),
      maxDoorForceLbf: 30,
      multipleInjection: false,
    };

    const office = mechanical.stairwellPressurization(ctx, officeSpec);
    if (!office.ok) throw new Error(office.reason);

    const highRiseSingleSpec = {
      stairName: "Stair B (20-Story High-Rise, Single Injection)",
      basis: "NFPA 92-2024 winter stack check (0 °F outdoor, 240 ft shaft, single injection)",
      stories: 20,
      floorToFloor: units.ft(12),
      sprinklered: true,
      pressureBasis: "ibc_stair" as const,
      openDoorsCount: 1,
      outdoorTemp: units.of("temperature", 0, "degF"),
      indoorTemp: units.of("temperature", 70, "degF"),
      multipleInjection: false,
    };
    const highRiseSingle = mechanical.stairwellPressurization(ctx, highRiseSingleSpec);
    if (!highRiseSingle.ok) throw new Error(highRiseSingle.reason);

    const highRiseMultiSpec = {
      ...highRiseSingleSpec,
      stairName: "Stair B (20-Story High-Rise, Multi-Injection)",
      basis: "NFPA 92-2024 winter stack check (0 °F outdoor, 240 ft shaft, 7 balanced injection zones)",
      multipleInjection: true,
    };
    const highRiseMulti = mechanical.stairwellPressurization(ctx, highRiseMultiSpec);
    if (!highRiseMulti.ok) throw new Error(highRiseMulti.reason);

    const val = (run: typeof office.run, key: string) => run.values.find((v) => v.key === key)?.value ?? null;

    ctx.decisions.record({
      subject: { kind: "model" },
      key: "stair_b_pressurization_injection_strategy",
      value: "multiple_injection_every_3_floors",
      reasoning:
        "Single-point injection at 0 °F produced peak ΔP " +
        String(val(highRiseSingle.run, "peak_dp_inwc")) +
        " in. w.g. and door opening force " +
        String(val(highRiseSingle.run, "actual_door_force_lbf")) +
        " lbf (> 30 lbf IBC §1010.1.3 limit). Balanced multiple injection reduced peak ΔP to " +
        String(val(highRiseMulti.run, "peak_dp_inwc")) +
        " in. w.g. and door force to " +
        String(val(highRiseMulti.run, "actual_door_force_lbf")) +
        " lbf.",
      publicNote: "Selected multiple-point stairwell pressurization injection for 20-story high-rise to stay below 30 lbf door opening force.",
      decidedBy: "Mechanical Engineer (NFPA 92 Example)",
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "STAIRWELL PRESSURIZATION (NFPA 92 / IBC 909.20)",
      discipline: "mechanical",
    });

    const officeBlock = mechanical.stairwellPressurizationBlock({
      ...officeSpec,
      mark: "STAIR A (8-STORY)",
    });
    const highRiseBlock = mechanical.stairwellPressurizationBlock({
      ...highRiseMultiSpec,
      mark: "STAIR B (20-STORY MULTI-INJ)",
    });

    documents.placeCalcBlock(
      ctx,
      sheet,
      officeBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      { title: "STAIR A — 8-STORY OFFICE PRESSURIZATION (NFPA 92)", options: officeBlock.options },
    );
    documents.placeCalcBlock(
      ctx,
      sheet,
      highRiseBlock.template,
      { x: units.mm(430), y: units.mm(25) },
      { title: "STAIR B — 20-STORY HIGH-RISE MULTI-INJECTION (NFPA 92)", options: highRiseBlock.options },
    );

    const layout = documents.inspectSheetLayout(ctx, sheet);

    ctx.report("Stairwell pressurization (NFPA 92-2024)", {
      stairA_office: {
        status: val(office.run, "status"),
        peakDpInWc: val(office.run, "peak_dp_inwc"),
        doorForceLbf: val(office.run, "actual_door_force_lbf"),
        requiredSupplyCfm: val(office.run, "required_supply_cfm"),
      },
      stairB_singleInjection: {
        status: val(highRiseSingle.run, "status"),
        peakDpInWc: val(highRiseSingle.run, "peak_dp_inwc"),
        doorForceLbf: val(highRiseSingle.run, "actual_door_force_lbf"),
        reliefDamperAreaSf: val(highRiseSingle.run, "relief_damper_area_sf"),
      },
      stairB_multiInjection: {
        status: val(highRiseMulti.run, "status"),
        injectionZones: val(highRiseMulti.run, "injection_zones"),
        peakDpInWc: val(highRiseMulti.run, "peak_dp_inwc"),
        doorForceLbf: val(highRiseMulti.run, "actual_door_force_lbf"),
        requiredSupplyCfm: val(highRiseMulti.run, "required_supply_cfm"),
      },
      sheetLayout: {
        sheetNumber: params.sheet,
        overlaps: layout.overlaps.length,
        outOfBounds: layout.outOfBounds.length,
      },
    });
  },
});
