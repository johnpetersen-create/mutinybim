// SPDX-License-Identifier: Apache-2.0
/**
 * NFPA 72-2022 Fire Alarm Notification Appliance Circuit (NAC) voltage drop,
 * end-of-line minimum operating voltage, AHJ spare current margin, and
 * §10.6.7.2 secondary battery sizing via `electrical.nacVoltageDrop` and
 * `electrical.nacVoltageDropBlock`.
 *
 * Places two side-by-side live calculation blocks on sheet E-710:
 * - NAC-1: Commercial Office Corridor Class B point-to-point NAC (14 AWG, 4 zones, 350 ft, 1.80 A) -> PASS
 * - NAC-2: High-Rise Voice Evacuation Class A return-loop booster (12 AWG, 15 min alarm, 18 Ah provided) -> PASS
 *
 * Also reports an undersized warehouse run (16 AWG -> FAIL, recommends 12 AWG)
 * and an overloaded circuit check (2.65 A > 2.40 A usable limit -> FAIL).
 *
 * Run it: `npm run example -- fire-alarm-nac-voltage-drop`
 */
import { defineScript, documents, electrical, units, type NacVoltageDropSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet"], calc: ["electrical.nac_voltage_drop"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "E-710", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("NFPA 72-2022 fire alarm NAC voltage drop and battery sizing sheet");
    ctx.note({
      publicNote:
        "Run NFPA 72-2022 fire alarm NAC voltage drop, UL 864/1971 end-of-line operating voltage, 20% AHJ spare current reserve, and §10.6.7.2 secondary battery sizing via electrical.nacVoltageDrop, and place two side-by-side live calculation blocks (NAC-1 Office Corridor Class B and NAC-2 High-Rise Voice Class A) on sheet E-710.",
    });

    const nacOneInputs: NacVoltageDropSpec = {
      mark: "NAC-1",
      circuit_class: "class_b",
      wire_awg: "14",
      panel_nominal_v: 24,
      panel_battery_min_v: 20.4,
      min_appliance_operating_v: 16.0,
      panel_nac_rating_a: 3.0,
      spare_current_margin_pct: 20,
      segments: [
        { label: "FACP to Corridor Zone 1", distance_from_prev_ft: 100, appliance_count: 3, current_per_appliance_a: 0.15 },
        { label: "Zone 1 to Corridor Zone 2", distance_from_prev_ft: 90, appliance_count: 3, current_per_appliance_a: 0.15 },
        { label: "Zone 2 to Corridor Zone 3", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
        { label: "Zone 3 to Corridor Zone 4 (EOL)", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
      ],
      standby_current_a: 0.2,
      standby_hours: 24,
      alarm_minutes: 5,
      battery_safety_factor: 1.2,
    };

    const nacTwoInputs: NacVoltageDropSpec = {
      mark: "NAC-2",
      circuit_class: "class_a",
      wire_awg: "12",
      panel_nominal_v: 24,
      panel_battery_min_v: 20.4,
      min_appliance_operating_v: 16.0,
      panel_nac_rating_a: 3.0,
      spare_current_margin_pct: 20,
      segments: [
        { label: "Booster to Floor 12", distance_from_prev_ft: 140, appliance_count: 5, current_per_appliance_a: 0.14 },
        { label: "Floor 12 to Floor 13", distance_from_prev_ft: 110, appliance_count: 5, current_per_appliance_a: 0.14 },
        { label: "Floor 13 to Floor 14", distance_from_prev_ft: 110, appliance_count: 5, current_per_appliance_a: 0.14 },
      ],
      return_leg_ft: 120,
      standby_current_a: 0.35,
      standby_hours: 24,
      alarm_minutes: 15,
      battery_safety_factor: 1.2,
      provided_battery_ah: 18,
    };

    const warehouseFail = electrical.nacVoltageDrop(ctx, {
      mark: "NAC-WH-1",
      circuit_class: "class_b",
      wire_awg: "16",
      total_run_ft: 450,
      total_alarm_current_a: 2.2,
      standby_current_a: 0.15,
    });

    const overloadedFail = electrical.nacVoltageDrop(ctx, {
      mark: "NAC-OVL",
      circuit_class: "class_b",
      wire_awg: "12",
      total_run_ft: 200,
      total_alarm_current_a: 2.65,
      standby_current_a: 0.1,
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "FIRE ALARM NAC VOLTAGE DROP & BATTERY SIZING",
      discipline: "electrical",
    });

    const blockOne = electrical.nacVoltageDropBlock(ctx, {
      sheet,
      at: { x: units.mm(25), y: units.mm(25) },
      mark: "NAC-1 (Office Corridor Class B)",
      title: "NAC-1 OFFICE CORRIDOR CLASS B VOLTAGE DROP (PASS)",
      inputs: nacOneInputs,
    });

    const blockTwo = electrical.nacVoltageDropBlock(ctx, {
      sheet,
      at: { x: units.mm(410), y: units.mm(25) },
      mark: "NAC-2 (High-Rise Voice Class A)",
      title: "NAC-2 HIGH-RISE VOICE CLASS A BOOSTER (PASS)",
      inputs: nacTwoInputs,
    });

    const refCount = ctx.calcs().find((c) => c.id === "electrical.nac_voltage_drop")?.references.count ?? 0;

    ctx.report("NFPA 72 NAC voltage drop summary", {
      sheet,
      reference_cases: refCount,
      nac_one_office_class_b: {
        itemId: blockOne.itemId,
        status: blockOne.result.status,
        vd_v: blockOne.result.worstCaseVdV,
        eol_v: blockOne.result.eolVoltageV,
        recommended_awg: blockOne.result.recommendedWireAwg,
        required_battery_ah: blockOne.result.battery.requiredBatteryAh,
        selected_battery_ah: blockOne.result.battery.selectedBatteryAh,
      },
      nac_two_voice_class_a: {
        itemId: blockTwo.itemId,
        status: blockTwo.result.status,
        vd_v: blockTwo.result.worstCaseVdV,
        eol_v: blockTwo.result.eolVoltageV,
        governing_feed: blockTwo.result.governingFeedDirection,
        required_battery_ah: blockTwo.result.battery.requiredBatteryAh,
        provided_battery_ah: blockTwo.result.battery.providedBatteryAh,
      },
      warehouse_undersized_check: {
        status: warehouseFail.status,
        vd_v: warehouseFail.worstCaseVdV,
        eol_v: warehouseFail.eolVoltageV,
        recommended_awg: warehouseFail.recommendedWireAwg,
      },
      overloaded_spare_margin_check: {
        status: overloadedFail.status,
        eol_voltage_ok: overloadedFail.compliance.eolVoltageOk,
        spare_margin_ok: overloadedFail.compliance.spareMarginOk,
        failed_checks: overloadedFail.failedChecks,
      },
    });
  },
});
